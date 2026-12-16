namespace Gaslight
{
    using System;
    using System.Collections.Generic;
    using System.Diagnostics;
    using System.Runtime.InteropServices;

    // Each 20 ms frame contains independent MC channels. Averaging the stereo
    // waveform would lose level on a single microphone, or cancel opposite phases.
    internal sealed class McGate
    {
        internal const int Samples = 960 * 2;
        internal const int HoldFrames = 60;
        private const int AttackFrames = 4;
        private readonly double threshold;
        private int attack, hold;
        internal bool Open { get { return hold > 0; } }

        internal McGate(double db)
        {
            if (!(db >= -80 && db <= 0))
                throw new ArgumentOutOfRangeException("db", "Use -80 to 0 dBFS for the MC threshold.");
            threshold = Math.Pow(10, db / 10) * 32768 * 32768 * (Samples / 2);
        }

        internal void Clear() { attack = hold = 0; }

        internal void Observe(short[] data)
        {
            if (data == null || data.Length != Samples)
                throw new ArgumentException("Expected one complete stereo MC frame.");
            long left = 0, right = 0;
            for (int i = 0; i < Samples; i += 2)
            {
                left += data[i] * data[i];
                right += data[i + 1] * data[i + 1];
            }
            if (Math.Max(left, right) >= threshold)
            {
                if (attack < AttackFrames) ++attack;
                if (Open || attack == AttackFrames) hold = HoldFrames;
            }
            else
            {
                attack = 0;
                if (hold > 0) --hold;
            }
        }
    }

    // Optional local MC meter. No input is opened by Devices(), and no default
    // mapper, fallback, or automatic reconnection is used when the cable changes.
    public sealed class McInput : IDisposable
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct Caps
        {
            internal ushort Vendor, Product;
            internal uint Version;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] internal string Name;
            internal uint Formats;
            internal ushort Channels, Reserved;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 2)]
        private struct Format
        {
            internal ushort Tag, Channels;
            internal uint Rate, ByteRate;
            internal ushort Alignment, Bits, Extra;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Header
        {
            internal IntPtr Data;
            internal uint Length, Recorded;
            internal UIntPtr User;
            internal uint Flags, Loops;
            internal IntPtr Next;
            internal UIntPtr Reserved;
        }

        private const string Winmm = "winmm.dll";
        [DllImport(Winmm)] private static extern uint waveInGetNumDevs();
        [DllImport(Winmm, ExactSpelling = true)] private static extern uint waveInGetDevCapsW(IntPtr id, out Caps caps, uint size);
        [DllImport(Winmm)] private static extern uint waveInOpen(out IntPtr device, uint index, ref Format format, UIntPtr callback, UIntPtr user, uint options);
        [DllImport(Winmm)] private static extern uint waveInPrepareHeader(IntPtr device, IntPtr header, uint size);
        [DllImport(Winmm)] private static extern uint waveInAddBuffer(IntPtr device, IntPtr header, uint size);
        [DllImport(Winmm)] private static extern uint waveInStart(IntPtr device);
        [DllImport(Winmm)] private static extern uint waveInReset(IntPtr device);
        [DllImport(Winmm)] private static extern uint waveInUnprepareHeader(IntPtr device, IntPtr header, uint size);
        [DllImport(Winmm)] private static extern uint waveInClose(IntPtr device);

        private static void Check(uint result, string step)
        {
            if (result != 0) throw new InvalidOperationException("MC " + step + " failed, WinMM " + result + ".");
        }

        private static Caps GetCaps(IntPtr id)
        {
            Caps caps;
            Check(waveInGetDevCapsW(id, out caps, (uint)Marshal.SizeOf(typeof(Caps))), "device check");
            return caps;
        }

        private static Caps[] Enumerate()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT)
                throw new PlatformNotSupportedException("MC input requires Windows.");
            Caps[] caps = new Caps[waveInGetNumDevs()];
            for (uint i = 0; i < caps.Length; ++i) caps[i] = GetCaps(new IntPtr((long)i));
            return caps;
        }

        // WinMM truncates names to 31 characters. Reject collisions, even if one
        // of the colliding devices happens to be mono.
        internal static int Match(Caps[] caps, string name)
        {
            if (String.IsNullOrWhiteSpace(name)) return -1;
            int match = -1;
            for (int i = 0; i < caps.Length; ++i)
            {
                if (!String.Equals(name, caps[i].Name, StringComparison.Ordinal)) continue;
                if (match >= 0 || caps[i].Channels != 2) return -1;
                match = i;
            }
            return match;
        }

        public static string[] Devices()
        {
            Caps[] caps = Enumerate();
            List<string> names = new List<string>();
            for (int i = 0; i < caps.Length; ++i)
                if (Match(caps, caps[i].Name) == i) names.Add(caps[i].Name);
            return names.ToArray();
        }

        private const int Bytes = McGate.Samples * 2;
        private const uint Direct = 8; // WAVE_FORMAT_DIRECT | CALLBACK_NULL
        private static readonly int HeaderSize = Marshal.SizeOf(typeof(Header));
        private static readonly int FlagOffset = Marshal.OffsetOf(typeof(Header), "Flags").ToInt32();
        private static readonly int CountOffset = Marshal.OffsetOf(typeof(Header), "Recorded").ToInt32();
        private readonly IntPtr[] buffers = new IntPtr[16];
        private readonly short[] frame = new short[McGate.Samples];
        private readonly Stopwatch clock = new Stopwatch();
        private readonly McGate gate;
        private IntPtr device;
        private int next, prepared;
        public string Error { get; private set; }

        public McInput(string exactName, double thresholdDb)
        {
            if (String.IsNullOrWhiteSpace(exactName))
                throw new ArgumentException("No dedicated MC input selected.");
            gate = new McGate(thresholdDb);
            Caps[] caps = Enumerate();
            int index = Match(caps, exactName);
            if (index < 0) throw new InvalidOperationException("Select a unique stereo endpoint carrying WING 37/38 only.");
            Format format = new Format { Tag = 1, Channels = 2, Rate = 48000, ByteRate = 192000, Alignment = 4, Bits = 16 };
            Check(waveInOpen(out device, (uint)index, ref format, UIntPtr.Zero, UIntPtr.Zero, Direct), "open 48 kHz stereo");
            try
            {
                // Recheck the opened handle before recording in case endpoints changed.
                Caps current = GetCaps(device);
                if (current.Name != exactName || current.Channels != 2 ||
                    current.Vendor != caps[index].Vendor || current.Product != caps[index].Product)
                    throw new InvalidOperationException("MC device changed while opening.");
                for (int i = 0; i < buffers.Length; ++i)
                {
                    IntPtr p = buffers[i] = Marshal.AllocHGlobal(HeaderSize + Bytes);
                    Header header = new Header { Data = IntPtr.Add(p, HeaderSize), Length = Bytes };
                    Marshal.StructureToPtr(header, p, false);
                    Check(waveInPrepareHeader(device, p, (uint)HeaderSize), "prepare");
                    ++prepared;
                    Check(waveInAddBuffer(device, p, (uint)HeaderSize), "queue");
                }
                Check(waveInStart(device), "start");
                clock.Start();
            }
            catch { Dispose(); throw; }
        }

        public bool Poll()
        {
            lock (buffers)
            {
                if (device == IntPtr.Zero) return false;
                try
                {
                    // A stalled driver or a long sleep must never hold the logo up.
                    if (clock.ElapsedMilliseconds > 500)
                        throw new InvalidOperationException("MC input stalled. Check the endpoint before restarting.");
                    for (int i = 0; i < buffers.Length; ++i)
                    {
                        IntPtr p = buffers[next];
                        if ((Marshal.ReadInt32(p, FlagOffset) & 1) == 0) break; // WHDR_DONE
                        if (Marshal.ReadInt32(p, CountOffset) != Bytes)
                            throw new InvalidOperationException("MC capture returned an incomplete frame.");
                        Marshal.Copy(IntPtr.Add(p, HeaderSize), frame, 0, frame.Length);
                        gate.Observe(frame);
                        Array.Clear(frame, 0, frame.Length);
                        Marshal.WriteInt32(p, CountOffset, 0);
                        Check(waveInAddBuffer(device, p, (uint)HeaderSize), "requeue");
                        next = (next + 1) % buffers.Length;
                        clock.Restart();
                    }
                    return gate.Open;
                }
                catch (Exception ex)
                {
                    Error = ex.Message;
                    Dispose();
                    return false;
                }
            }
        }

        public void Dispose()
        {
            lock (buffers)
            {
                if (device == IntPtr.Zero) return;
                gate.Clear();
                Array.Clear(frame, 0, frame.Length);
                waveInReset(device);
                for (int i = 0; i < buffers.Length; ++i)
                {
                    IntPtr p = buffers[i];
                    if (p == IntPtr.Zero) continue;
                    // Never release native memory still owned by a broken driver.
                    if (i < prepared && waveInUnprepareHeader(device, p, (uint)HeaderSize) != 0)
                    {
                        Error = "MC driver did not release its buffers. Restart the receiver.";
                        continue;
                    }
                    Marshal.Copy(frame, 0, IntPtr.Add(p, HeaderSize), frame.Length);
                    Marshal.FreeHGlobal(p);
                    buffers[i] = IntPtr.Zero;
                }
                if (waveInClose(device) != 0) Error = "MC device did not close. Restart the receiver.";
                device = IntPtr.Zero;
            }
        }
    }
}
