// Compatible with Windows PowerShell 5.1 / .NET Framework. No third-party OSC runtime.
namespace Gaslight
{
    using System;
    using System.Collections.Generic;
    using System.Net;
    using System.Net.Sockets;
    using System.Runtime.InteropServices;
    using System.Text;

    public static class Osc
    {
        internal const int MaxPacket = 16384;
        const int MaxPath = 512;
        const int MaxBundleItems = 64;
        const int MaxBundleDepth = 3;
        static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        static readonly byte[] Bundle = Encoding.ASCII.GetBytes("#bundle\0");

        [StructLayout(LayoutKind.Explicit)]
        struct Bits
        {
            [FieldOffset(0)] public float Number;
            [FieldOffset(0)] public uint Word;
        }

        static bool IsAddress(string path)
        {
            if (String.IsNullOrEmpty(path) || path.Length < 2 || path.Length > MaxPath ||
                path[0] != '/' || path[path.Length - 1] == '/' || path.Contains("//")) return false;
            foreach (char c in path)
                if (c < 33 || c > 126 || "#*,?[]{}".IndexOf(c) >= 0) return false;
            return true;
        }

        static void PutWord(byte[] data, int at, uint word)
        {
            unchecked {
                data[at] = (byte)(word >> 24);
                data[at + 1] = (byte)(word >> 16);
                data[at + 2] = (byte)(word >> 8);
                data[at + 3] = (byte)word;
            }
        }

        static uint Word(byte[] data, int at)
        {
            return ((uint)data[at] << 24) | ((uint)data[at+1] << 16) |
                ((uint)data[at+2] << 8) | data[at+3];
        }

        // Null means an address-only trigger. UInt32 represents RGBA, in that order.
        public static byte[] Encode(string path, object arg)
        {
            if (!IsAddress(path)) throw new ArgumentException("Expected a literal OSC address", "path");
            int types = (path.Length + 4) & ~3;
            int size = 4;
            uint word = 0;
            byte tag;
            string value = arg as string;
            if (arg == null) { tag = 0; size = 0; }
            else if (value != null) {
                if (value.Length > MaxPacket || value.IndexOf('\0') >= 0)
                    throw new ArgumentException("Invalid OSC string", "arg");
                tag = (byte)'s';
                size = (Utf8.GetByteCount(value) + 4) & ~3;
            }
            else if (arg is int) { tag = (byte)'i'; word = unchecked((uint)(int)arg); }
            else if (arg is uint) { tag = (byte)'r'; word = (uint)arg; }
            else if (arg is float) {
                float n = (float)arg;
                if (Single.IsNaN(n) || Single.IsInfinity(n)) throw new ArgumentException("Non-finite OSC number", "arg");
                tag = (byte)'f';
                word = (new Bits { Number = n }).Word;
            }
            else throw new ArgumentException("Unsupported OSC argument type", "arg");

            int start = types + 4;
            if (start + size > MaxPacket) throw new ArgumentException("OSC packet too large", "arg");
            byte[] data = new byte[start + size];
            Encoding.ASCII.GetBytes(path, 0, path.Length, data, 0);
            data[types] = (byte)',';
            data[types + 1] = tag;
            if (value != null) Utf8.GetBytes(value, 0, value.Length, data, start);
            else if (size != 0) PutWord(data, start, word);
            return data;
        }

        // Strings end in one NUL plus zero padding to a four-byte boundary.
        static bool GetString(byte[] data, ref int offset, int end, int limit, out string value)
        {
            value = null;
            int stop = Array.IndexOf(data, (byte)0, offset, Math.Min(end - offset, limit + 1));
            if (stop < 0) return false;
            int next = (stop + 4) & ~3;
            if (next > end) return false;
            for (int i = stop + 1; i < next; i++) if (data[i] != 0) return false;
            try { value = Utf8.GetString(data, offset, stop - offset); }
            catch (DecoderFallbackException) { return false; }
            offset = next;
            return true;
        }

        public static bool TryDecode(byte[] data, out string path, out object arg)
        {
            return Decode(data, 0, data == null ? 0 : data.Length, out path, out arg);
        }

        internal static bool Decode(byte[] data, int pos, int end, out string path, out object arg)
        {
            path = null; arg = null;
            if (data == null || end - pos < 8 || end - pos > MaxPacket || ((end - pos) & 3) != 0) return false;
            string address;
            if (!GetString(data, ref pos, end, MaxPath, out address) || !IsAddress(address)) return false;
            if (end - pos < 4 || data[pos] != ',' || data[pos+2] != 0 || data[pos+3] != 0) return false;
            int tag = data[pos+1];
            pos += 4;
            if (tag == 0) {
                if (pos != end) return false;
            } else if (tag == 's') {
                string value;
                if (!GetString(data, ref pos, end, MaxPacket, out value) || pos != end) return false;
                arg = value;
            } else {
                if (end - pos != 4) return false;
                uint word = Word(data, pos);
                if (tag == 'i') arg = unchecked((int)word);
                else if (tag == 'r') arg = word;
                else if (tag == 'f') {
                    float n = (new Bits { Word = word }).Number;
                    if (Single.IsInfinity(n) || Single.IsNaN(n)) return false;
                    arg = n;
                } else return false;
            }
            path = address;
            return true;
        }

        // For live audio analysis only. Interpret bundle entries as telemetry on
        // arrival, with no scheduled delivery. Reject malformed bundles as a unit.
        public static IEnumerable<KeyValuePair<string, object>> Read(byte[] data)
        {
            return Read(data, data == null ? 0 : data.Length);
        }

        internal static IEnumerable<KeyValuePair<string, object>> Read(byte[] data, int end)
        {
            var pairs = new List<KeyValuePair<string, object>>();
            int budget = MaxBundleItems;
            if (data == null || end < 8 || end > MaxPacket || (end & 3) != 0 ||
                !Unpack(data, 0, end, 0, ref budget, pairs)) pairs.Clear();
            return pairs;
        }

        static bool Unpack(byte[] data, int pos, int end, int depth, ref int budget,
                           List<KeyValuePair<string, object>> pairs)
        {
            if (data[pos] != '#') {
                string path; object arg;
                if (!Decode(data, pos, end, out path, out arg)) return false;
                pairs.Add(new KeyValuePair<string, object>(path, arg));
                return true;
            }
            if (depth >= MaxBundleDepth || end - pos < 16) return false;
            for (int i = 0; i < Bundle.Length; ++i) if (data[pos+i] != Bundle[i]) return false;
            pos += 16; // #bundle and 64-bit time tag
            while (pos < end) {
                if (--budget < 0 || end - pos < 4) return false;
                uint length = Word(data, pos);
                pos += 4;
                if (length < 8 || length > end - pos || (length & 3) != 0) return false;
                if (!Unpack(data, pos, pos + (int)length, depth + 1, ref budget, pairs)) return false;
                pos += (int)length;
            }
            return true;
        }
    }

    // Caller pins MA and DJ source addresses and validates the state strings.
    // No route can forward an arbitrary incoming packet to another LAN host.
    public sealed class Ports : IDisposable
    {
        const int MaxPerPort = 32;
        readonly byte[] buffer = new byte[Osc.MaxPacket + 1];
        readonly IPEndPoint arena, syn;
        Socket controls, audio, sender;
        bool disposed;
        readonly bool automatic;
        internal Action<string,string> Challenge { get; set; }

        static Socket Open(IPAddress ip, int port)
        {
            var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);
            try {
                socket.ExclusiveAddressUse = true;
                socket.Bind(new IPEndPoint(ip, port));
                socket.Blocking = false;
                return socket;
            } catch { socket.Close(); throw; }
        }

        public Ports(string bindAddress, int port, int arenaPort, int synPort, int audioPort, bool live)
            : this(bindAddress, port, arenaPort, synPort, audioPort, live, false) {}

        internal Ports(string bindAddress, int port, int arenaPort, int synPort, int audioPort, bool live, bool followLan)
        {
            automatic = followLan;
            if (automatic && port != 9160) throw new ArgumentException("Automatic addressing requires UDP 9160.");
            IPAddress ip;
            if (!IPAddress.TryParse(bindAddress, out ip) || ip.AddressFamily != AddressFamily.InterNetwork ||
                ip.ToString() != bindAddress) throw new ArgumentException("Expected a local IPv4 address", "bindAddress");
            byte[] b = ip.GetAddressBytes();
            if (b[3] == 0 || b[3] == 255 || !(ip.Equals(IPAddress.Loopback) || b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
                (b[0] == 192 && b[1] == 168))) throw new ArgumentException("Bind only to a private IPv4 or 127.0.0.1", "bindAddress");
            if (port < 1 || port > 65535 || arenaPort < 1 || arenaPort > 65535 ||
                synPort < 1 || synPort > 65535 || audioPort < 0 || audioPort > 65535)
                throw new ArgumentException("Invalid UDP port");
            if (new HashSet<int> {port, arenaPort, synPort, audioPort}.Count != 4)
                throw new ArgumentException("Configure separate UDP ports for each role");

            arena = new IPEndPoint(IPAddress.Loopback, arenaPort);
            syn = new IPEndPoint(IPAddress.Loopback, synPort);
            try {
                if (!automatic) controls = Open(ip, port);
                if (audioPort != 0) audio = Open(IPAddress.Loopback, audioPort);
                if (live) sender = Open(IPAddress.Loopback, 0);
            } catch { Dispose(); throw; }
        }

        // Only the LAN socket follows DHCP. Keep local OSC and audio independent.
        internal void BindLan(string address)
        {
            if (!automatic || disposed) throw new InvalidOperationException("No automatic receiver.");
            if (controls != null) { controls.Close(); controls = null; }
            if (address == null) return;
            var ip = IPAddress.Parse(address);
            byte[] b = ip.GetAddressBytes();
            if (b.Length != 4 || !(b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
                (b[0] == 192 && b[1] == 168))) throw new ArgumentException("Expected a private Ethernet address.");
            var next = Open(ip, 9160);
            try {
                next.SetSocketOption(SocketOptionLevel.IP, SocketOptionName.PacketInformation, true);
                next.EnableBroadcast = true;
                controls = next;
            } catch { next.Close(); throw; }
        }

        internal void SendBeacon(string destination, string beacon)
        {
            if (!automatic || controls == null) return;
            controls.SendTo(Encoding.ASCII.GetBytes(beacon), new IPEndPoint(IPAddress.Parse(destination), 9150));
        }

        internal static string ChallengeNonce(byte[] data, int size, IPAddress destination, IPAddress local)
        {
            if (size != 32 || data == null || data.Length < size || local == null || !local.Equals(destination)) return null;
            string raw = Encoding.ASCII.GetString(data, 0, size);
            if (!raw.StartsWith("FNMVISQ|", StringComparison.Ordinal)) return null;
            for (int i=8; i<size; i++)
                if (!(raw[i] >= 'a' && raw[i] <= 'f' || raw[i] >= '0' && raw[i] <= '9')) return null;
            return raw.Substring(8);
        }

        public int Poll(Action<string,string,object> onMessage)
        {
            if (disposed) throw new ObjectDisposedException("Ports");
            if (onMessage == null) throw new ArgumentNullException("onMessage");
            int count = controls == null ? 0 : Drain(controls, false, onMessage);
            if (audio != null) count += Drain(audio, true, onMessage);
            return count;
        }

        int Drain(Socket socket, bool telemetry, Action<string,string,object> deliver)
        {
            int count = 0;
            EndPoint source = new IPEndPoint(IPAddress.Any, 0);
            for (int i = 0; i < (telemetry ? 128 : MaxPerPort) && !disposed && socket.Poll(0, SelectMode.SelectRead); ++i) {
                int size;
                IPAddress destination = null;
                try {
                    if (!telemetry && automatic) {
                        IPPacketInformation info;
                        SocketFlags flags = SocketFlags.None;
                        size = socket.ReceiveMessageFrom(buffer, 0, buffer.Length, ref flags, ref source, out info);
                        destination = info.Address;
                    } else size = socket.ReceiveFrom(buffer, ref source);
                }
                catch (SocketException ex) {
                    if (ex.SocketErrorCode == SocketError.WouldBlock) break;
                    if (ex.SocketErrorCode == SocketError.MessageSize || ex.SocketErrorCode == SocketError.ConnectionReset) continue;
                    throw;
                }
                if (!telemetry && automatic && size == 32 && buffer[0] == (byte)'F') {
                    string nonce = ChallengeNonce(buffer, size, destination, ((IPEndPoint)socket.LocalEndPoint).Address);
                    if (nonce != null && Challenge != null) Challenge(((IPEndPoint)source).Address.ToString(), nonce);
                    continue;
                }
                count += Route(telemetry, ((IPEndPoint)source).Address, buffer, size, deliver);
            }
            return count;
        }

        internal static int Route(bool telemetry, IPAddress source, byte[] data, int size,
                                  Action<string,string,object> deliver)
        {
            // One spare byte distinguishes a truncated oversized packet on Unix.
            if (size < 8 || size > Osc.MaxPacket || size > data.Length) return 0;
            if (telemetry) {
                if (!source.Equals(IPAddress.Loopback)) return 0;
                int count = 0;
                foreach (var item in Osc.Read(data, size)) {
                    if (item.Key.StartsWith("/fnm/", StringComparison.OrdinalIgnoreCase)) continue;
                    deliver("127.0.0.1", item.Key, item.Value);
                    ++count;
                }
                return count;
            }
            string path; object arg;
            if (!Osc.Decode(data, 0, size, out path, out arg) || !(arg is string) ||
                (path != "/fnm/ma" && path != "/fnm/dj" && path != "/fnm/palette")) return 0;
            deliver(source.ToString(), path, arg);
            return 1;
        }

        public void Send(bool syn, string path, object arg)
        {
            if (disposed) throw new ObjectDisposedException("Ports");
            if (sender == null) return;
            sender.SendTo(Osc.Encode(path, arg), syn ? this.syn : arena);
        }

        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            if (sender != null) sender.Close();
            if (audio != null) audio.Close();
            if (controls != null) controls.Close();
        }
    }
}
