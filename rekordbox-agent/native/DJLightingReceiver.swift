import Foundation
import AppKit
import CoreMIDI
import Darwin

// No mixer/deck controls or hardware MIDI output. JSON lines go only to the parent.
let args = Array(CommandLine.arguments.dropFirst())
func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    do { try FileHandle.standardOutput.write(contentsOf: data + Data([10])) } catch { exit(0) }
}
struct Estimator {
    var times: [Double] = []
    mutating func tick(_ now: Double) -> Double? {
        if let last = times.last, now <= last || now - last > 0.5 { times.removeAll() }
        times.append(now); if times.count > 97 { times.removeFirst(times.count - 97) }
        guard times.count >= 49, let first = times.first, now > first else { return nil }
        let bpm = 60 * Double(times.count - 1) / (24 * (now - first))
        return bpm.isFinite && bpm >= 30 && bpm <= 300 ? bpm : nil
    }
}
// Decode channel messages on the serial worker. Real-time bytes can occur
// between any two bytes, including inside running-status controller pairs.
struct A9Decoder {
    private var status: UInt8 = 0
    private var first: UInt8?
    mutating func decode(_ bytes: [UInt8]) -> [[Int]] {
        var messages = [[Int]]()
        for b in bytes {
            if b >= 0xf8 { continue }
            if b >= 0x80 {
                status = b < 0xf0 ? b : 0 // System common / SysEx cancels running status.
                first = nil
                continue
            }
            let kind = status & 0xf0
            guard kind == 0xb0 || kind == 0x90 else { continue }
            guard let key = first else { first = b; continue }
            first = nil
            if kind == 0xb0 || (1...8).contains(key) {
                messages.append([Int(status), Int(key), Int(b)])
            }
        }
        return messages
    }
}
if args == ["--self-test"] {
    var decoder = A9Decoder()
    precondition(decoder.decode([0xb1,9,0xf8,64,8,0,7,127,21,1,15,2,14,3]) ==
        [[0xb1,9,64],[0xb1,8,0],[0xb1,7,127],[0xb1,21,1],[0xb1,15,2],[0xb1,14,3]])
    precondition(decoder.decode([0x9f,8,127,0xbf,0x5b,0xf8,99,0x72]) == [[0x9f,8,127],[0xbf,0x5b,99]])
    precondition(decoder.decode([0xf8,127,0x72,0]) == [[0xbf,0x72,127],[0xbf,0x72,0]])
    precondition(decoder.decode([0x90,0x72,127,0xc0,0x72,0x7f,0x80,3,0]).isEmpty)
    precondition(decoder.decode([0xb0,0x72,0xf0,0x72,127,0xf7,0x72,127]).isEmpty)
    for bpm in [60.0, 127.4, 225.0] {
        var e = Estimator(); var result: Double?
        for i in 0...100 { result = e.tick(Double(i) * 60 / bpm / 24) }
        precondition(abs(result! - bpm) < 0.0001)
        _ = e.tick(1000); precondition(e.times.count == 1)
    }
    emit(["type": "test", "passed": true]); exit(0)
}
let parent = getppid()
let eqCheck = args == ["--eq-check"]
var captureInterface: String?
if args.count == 2 && args[0] == "--capture" { captureInterface = args[1] }
else if !args.isEmpty && !eqCheck { emit(["type": "error", "message": "Invalid receiver arguments"]); exit(2) }
signal(SIGPIPE, SIG_IGN)
let queue = DispatchQueue(label: "DJBridgeLighting", qos: .userInteractive)
func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e9 }
var client = MIDIClientRef(), input = MIDIPortRef(), relay = MIDIEndpointRef()
var connected = Set<MIDIEndpointRef>()
func displayName(_ endpoint: MIDIEndpointRef) -> String {
    var value: Unmanaged<CFString>?
    guard MIDIObjectGetStringProperty(endpoint, kMIDIPropertyDisplayName, &value) == noErr else { return "" }
    return value?.takeRetainedValue() as String? ?? ""
}
var a9 = A9Decoder()
func reconnect() {
    guard input != 0 else { return }
    let previous = connected
    var current = Set<MIDIEndpointRef>()
    for i in 0..<MIDIGetNumberOfSources() {
        let source = MIDIGetSource(i)
        if displayName(source) == "DJM-A9" { current.insert(source) }
    }
    let sources = current.count
    if sources > 1 { current.removeAll() }
    for source in connected.subtracting(current) { MIDIPortDisconnectSource(input, source) }
    connected.formIntersection(current)
    for source in current.subtracting(connected) {
        if MIDIPortConnectSource(input, source, nil) == noErr { connected.insert(source) }
    }
    if previous != connected {
        a9 = A9Decoder()
        estimator.times.removeAll()
        lastReport = 0
    }
    emit(["type": "usb", "connected": !connected.isEmpty, "changed": previous != connected, "sources": sources])
}
var estimator = Estimator(), lastReport = 0.0
// USB is optional. Keep the DJ network receiver alive if MIDI starts late,
// and retry the missing client, port or mixer without changing the MA lease.
func checkUSB() {
    if input != 0 { reconnect(); return }
    if client == 0 && MIDIClientCreateWithBlock("DJ Bridge Lighting" as CFString, &client, { _ in queue.async { reconnect() } }) != noErr {
        client = 0
        emit(["type": "usb", "connected": false, "sources": 0])
        return
    }
    // The USB check only subscribes to mixer input. Do not create the virtual clock port.
    if !eqCheck && relay == 0 { _ = MIDISourceCreate(client, "A9 Network Beat" as CFString, &relay) }
    let result = MIDIInputPortCreateWithBlock(client, "A9 clock" as CFString, &input, { list, _ in
        var p = UnsafeRawPointer(list).advanced(by: MemoryLayout<MIDIPacketList>.offset(of: \.packet)!).assumingMemoryBound(to: MIDIPacket.self)
        var count = 0
        var midi = [UInt8]()
        for _ in 0..<list.pointee.numPackets {
            // A CoreMIDI packet can exceed the fixed data tuple's nominal size.
            let data = UnsafeRawPointer(p).advanced(by: MemoryLayout<MIDIPacket>.offset(of: \.data)!).assumingMemoryBound(to: UInt8.self)
            let bytes = UnsafeBufferPointer(start: data, count: Int(p.pointee.length))
            let ticks = bytes.filter { $0 == 0xf8 }
            if ticks.count != bytes.count { midi.append(contentsOf: bytes) }
            count += ticks.count
            // Preserve the old Lightkey clock source, without sending MIDI to hardware.
            if !eqCheck && !ticks.isEmpty && relay != 0 {
                var output = MIDIPacketList()
                withUnsafeMutablePointer(to: &output) { target in
                    let first = MIDIPacketListInit(target)
                    ticks.prefix(256).withUnsafeBufferPointer { bytes in
                        _ = MIDIPacketListAdd(target, MemoryLayout<MIDIPacketList>.size, first, p.pointee.timeStamp, bytes.count, bytes.baseAddress!)
                        MIDIReceived(relay, target)
                    }
                }
            }
            p = UnsafePointer(MIDIPacketNext(p))
        }
        if eqCheck && midi.isEmpty { return }
        let received = now(), tickCount = count
        queue.async { [midi] in
            // With two mixers the MIDI streams cannot be safely attributed.
            if connected.count == 1 && !midi.isEmpty {
                let messages = a9.decode(midi)
                for i in stride(from: 0, to: messages.count, by: 128) {
                    emit(["type": "a9", "messages": Array(messages[i..<min(i+128, messages.count)])])
                }
            }
            guard connected.count == 1, !eqCheck, tickCount == 1 else { if tickCount > 1 { estimator.times.removeAll() }; return }
            if let bpm = estimator.tick(received), received - lastReport >= 0.5 {
                lastReport = received; emit(["type": "tempo", "bpm": bpm])
            }
        }
    })
    if result == noErr { reconnect() }
    else {
        input = 0
        emit(["type": "usb", "connected": false, "sources": 0])
    }
}
queue.async { checkUSB() }
var capture: OpaquePointer?
var reader: DispatchSourceRead?
if let iface = captureInterface {
    var error = [CChar](repeating: 0, count: Int(PCAP_ERRBUF_SIZE))
    capture = pcap_open_live(iface, 512, 0, 10, &error)
    if let c = capture {
        var program = bpf_program()
        let filter = "udp dst port 50001 and udp[8:4] = 0x51737074 and (udp[18] = 3 or udp[18] = 40)"
        if pcap_datalink(c) == DLT_EN10MB && pcap_compile(c, &program, filter, 1, PCAP_NETMASK_UNKNOWN) == 0 {
            let set = pcap_setfilter(c, &program); pcap_freecode(&program)
            if set == 0 && pcap_setnonblock(c, 1, &error) == 0 {
                let fd = pcap_get_selectable_fd(c)
                if fd >= 0 {
                    reader = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
                    reader?.setEventHandler {
                        while true {
                            var header: UnsafeMutablePointer<pcap_pkthdr>?
                            var packet: UnsafePointer<UInt8>?
                            let result = pcap_next_ex(c, &header, &packet)
                            if result == 0 { break }
                            if result < 0 { emit(["type": "error", "message": "DJ network capture disconnected"]); exit(3) }
                            guard let h = header, let p = packet, h.pointee.caplen <= 512 else { continue }
                            let f = Array(UnsafeBufferPointer(start: p, count: Int(h.pointee.caplen)))
                            guard f.count >= 42, f[12] == 8, f[13] == 0, f[14] >> 4 == 4, f[23] == 17,
                                  f[20] & 0x3f == 0, f[21] == 0 else { continue }
                            let ihl = Int(f[14] & 15) * 4, u = 14 + ihl
                            guard ihl >= 20, f.count >= u + 8 else { continue }
                            let length = Int(f[u+4]) * 256 + Int(f[u+5])
                            guard length >= 8, f.count >= u + length else { continue }
                            let source = f[26..<30].map(String.init).joined(separator: ".")
                            emit(["type": "packet", "source": source, "payload": Data(f[(u+8)..<(u+length)]).base64EncodedString()])
                        }
                    }
                    reader?.resume(); emit(["type": "capture", "connected": true])
                }
            }
        }
        if reader == nil { pcap_close(c); capture = nil }
    }
    if reader == nil { emit(["type": "error", "message": "DJ beat port is busy and packet capture is unavailable. Check local network/capture permission or close the conflicting app."]) }
}
let life = DispatchSource.makeTimerSource(queue: queue)
life.schedule(deadline: .now() + 1, repeating: 1)
var lastSeratoCheck = 0.0
life.setEventHandler {
    if getppid() != parent || parent <= 1 { exit(0) }
    // A health report also protects against a missed device notification.
    checkUSB()
    if !eqCheck && now() - lastSeratoCheck >= 5 {
        lastSeratoCheck = now()
        let running = NSWorkspace.shared.runningApplications.contains { app in
            (app.bundleIdentifier ?? "").lowercased().hasPrefix("com.serato.")
        }
        emit(["type": "serato", "running": running])
    }
}
life.resume()
emit(["type": "ready"])
dispatchMain()
