using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

namespace Gaslight {
    // Optional BoothLan.ini next to Gaslight.ini: ReceiverMAC=<wired NIC>,
    // DJMAC=<wired DJ NIC>[,<another NIC>]. No file keeps manual addressing.
    // Refresh before binding, then periodically. Rebind if Bind changes. Only
    // call Approved for an incoming DJ/relay packet, never for direct XT data.
    // Local neighbor entries are a routing hint, not proof of identity.
    public sealed class BoothLan {
        public string ReceiverMac { get; private set; }
        public string Bind { get; private set; }
        public string Broadcast { get; private set; }

        readonly HashSet<string> djs = new HashSet<string>();
        readonly HashSet<string> accepted = new HashSet<string>();
        int index;
        uint network, mask;
        long sampled = -1;

        BoothLan() { Adapters = Wired; Neighbors = Snapshot; }

        static string Mac(string value) {
            string s = value.Trim().ToLowerInvariant();
            if (!Regex.IsMatch(s, @"\A(?:[0-9a-f]{12}|[0-9a-f]{2}([:-])[0-9a-f]{2}(?:\1[0-9a-f]{2}){4})\z"))
                throw new FormatException("BoothLan.ini needs six hexadecimal bytes per MAC.");
            byte[] mac = PhysicalAddress.Parse(s.Replace("-", "").Replace(":", "").ToUpperInvariant()).GetAddressBytes();
            if ((mac[0] & 1) != 0 || Array.TrueForAll(mac, b => b == mac[0]) || FormatMac(mac, 0) == "02:00:00:00:00:00")
                throw new FormatException("BoothLan.ini needs a real unicast MAC.");
            return FormatMac(mac, 0);
        }
        static string FormatMac(byte[] bytes, int start) {
            return BitConverter.ToString(bytes, start, 6).Replace('-', ':').ToLowerInvariant();
        }

        public static BoothLan Load(string folder) {
            string path = Path.Combine(folder, "BoothLan.ini");
            string[] lines;
            try {
                if (new FileInfo(path).Length > 4096) throw new FormatException("BoothLan.ini is too large.");
                lines = File.ReadAllLines(path);
            } catch (FileNotFoundException) { return null; }
            var lan = new BoothLan();
            foreach (string raw in lines) {
                string line = raw.Trim();
                if (line == "" || line.StartsWith("#")) continue;
                int at = line.IndexOf('=');
                if (at < 1) throw new FormatException("BoothLan.ini expects key=value.");
                string key = line.Substring(0, at).Trim().ToUpperInvariant(), val = line.Substring(at + 1);
                if (key == "RECEIVERMAC" && lan.ReceiverMac == null) lan.ReceiverMac = Mac(val);
                else if (key == "DJMAC" && lan.djs.Count == 0) {
                    foreach (string item in val.Split(','))
                        if (!lan.djs.Add(Mac(item))) throw new FormatException("Duplicate DJ MAC in BoothLan.ini.");
                } else throw new FormatException("Unknown or duplicated BoothLan.ini key.");
            }
            if (lan.ReceiverMac == null || lan.djs.Count == 0 || lan.djs.Contains(lan.ReceiverMac))
                throw new FormatException("BoothLan.ini needs distinct ReceiverMAC and DJMAC entries.");
            return lan;
        }

        // Injectable snapshots keep offline tests independent of host adapters and Windows.
        internal sealed class Adapter {
            internal string Mac;
            internal int Index;
            internal readonly List<Tuple<IPAddress,IPAddress>> Addresses = new List<Tuple<IPAddress,IPAddress>>();
        }
        internal Func<IEnumerable<Adapter>> Adapters;
        internal Func<byte[]> Neighbors;

        IEnumerable<Adapter> Wired() {
            foreach (var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                var kind = nic.NetworkInterfaceType;
                if (kind != NetworkInterfaceType.Ethernet && kind != NetworkInterfaceType.GigabitEthernet &&
                    kind != NetworkInterfaceType.FastEthernetFx && kind != NetworkInterfaceType.FastEthernetT) continue;
                byte[] address = nic.GetPhysicalAddress().GetAddressBytes();
                if (address.Length != 6 || FormatMac(address, 0) != ReceiverMac) continue;
                var link = new Adapter { Mac = ReceiverMac };
                if (nic.OperationalStatus == OperationalStatus.Up && nic.Supports(NetworkInterfaceComponent.IPv4)) {
                    var props = nic.GetIPProperties();
                    var v4 = props.GetIPv4Properties();
                    if (v4 == null) yield break;
                    link.Index = v4.Index;
                    foreach (var entry in props.UnicastAddresses)
                        if (entry.Address.AddressFamily == AddressFamily.InterNetwork &&
                            entry.DuplicateAddressDetectionState == DuplicateAddressDetectionState.Preferred)
                            link.Addresses.Add(Tuple.Create(entry.Address, entry.IPv4Mask));
                }
                yield return link;
            }
        }
        static uint Number(byte[] a, int n) {
            return ((uint)a[n] << 24) | ((uint)a[n+1] << 16) | ((uint)a[n+2] << 8) | a[n+3];
        }
        static string Address(uint n) {
            return (n >> 24) + "." + ((n >> 16) & 255) + "." + ((n >> 8) & 255) + "." + (n & 255);
        }
        static bool PrivateSubnet(uint ip, uint m) {
            uint host = ~m;
            if (host < 3 || host > 0xFFFFFF || (host & (host + 1)) != 0 ||
                (ip & host) == 0 || (ip & host) == host) return false;
            return ip >> 24 == 10 || (ip >> 20 == 0xAC1 && host <= 0xFFFFF) ||
                (ip >> 16 == 0xC0A8 && host <= 0xFFFF);
        }

        public bool Refresh() {
            string old = Bind;
            int oldIndex = index;
            uint oldMask = mask;
            Bind = Broadcast = null;
            try {
                Adapter found = null;
                foreach (var link in Adapters()) {
                    if (link.Mac != ReceiverMac) continue;
                    if (found != null) return false;
                    found = link;
                }
                if (found == null || found.Index <= 0) return false;
                string candidate = null;
                foreach (var pair in found.Addresses) {
                    if (pair.Item1.AddressFamily != AddressFamily.InterNetwork || pair.Item2 == null ||
                        pair.Item2.AddressFamily != AddressFamily.InterNetwork) continue;
                    uint ip = Number(pair.Item1.GetAddressBytes(), 0);
                    uint m = Number(pair.Item2.GetAddressBytes(), 0);
                    if (!PrivateSubnet(ip, m)) continue;
                    if (candidate != null) return false;
                    mask = m;
                    network = ip & mask;
                    candidate = pair.Item1.ToString();
                }
                if (candidate == null) return false;
                index = found.Index;
                Broadcast = Address(network | ~mask);
                Bind = candidate;
                return true;
            } catch (NetworkInformationException) { return false; }
              catch (NotSupportedException) { return false; }
            finally {
                if (Bind == null || Bind != old || index != oldIndex || mask != oldMask) {
                    sampled = -1;
                    accepted.Clear();
                }
            }
        }

        [DllImport("iphlpapi.dll", ExactSpelling=true)]
        static extern int GetIpNetTable([Out] byte[] data, ref int size, bool ordered);

        // Read an existing local IPv4 neighbor snapshot. Never send probes.
        static byte[] Snapshot() {
            int size = 0;
            if (GetIpNetTable(null, ref size, false) != 122 || size < 4 || size > 16*1024*1024) return null;
            var data = new byte[size];
            if (GetIpNetTable(data, ref size, false) != 0 || size < 4 || size > data.Length) return null;
            Array.Resize(ref data, size);
            return data;
        }

        bool Local(uint ip) {
            return (ip & mask) == network && ip != network && ip != (network | ~mask);
        }
        void Learn(byte[] table) {
            if (table == null || table.Length < 4) return;
            // MIB_IPNETTABLE: DWORD count followed by 24-byte MIB_IPNETROWs.
            // The four address bytes are in network order. Other DWORDs are native.
            int count = BitConverter.ToInt32(table, 0);
            if (count < 0 || count > (table.Length - 4) / 24) return;
            var ips = new HashSet<uint>();
            var conflicts = new HashSet<uint>();
            var matches = new Dictionary<string,uint>();
            for (int n=0, p=4; n<count; n++, p+=24) {
                if (BitConverter.ToInt32(table, p) != index) continue;
                uint ip = Number(table, p+16);
                if (!Local(ip)) continue;
                if (!ips.Add(ip)) conflicts.Add(ip);
                int type = BitConverter.ToInt32(table, p+20);
                if ((type != 3 && type != 4) || BitConverter.ToInt32(table, p+4) != 6) continue;
                string mac = FormatMac(table, p+8);
                if (!djs.Contains(mac)) continue;
                uint previous;
                if (matches.TryGetValue(mac, out previous)) {
                    conflicts.Add(previous);
                    conflicts.Add(ip);
                } else matches.Add(mac, ip);
            }
            foreach (uint ip in matches.Values) if (!conflicts.Contains(ip)) accepted.Add(Address(ip));
        }

        public bool Approved(string ip, long nowMilliseconds) {
            IPAddress addr;
            if (Bind == null || nowMilliseconds < 0 || ip == Bind || !IPAddress.TryParse(ip, out addr) ||
                addr.AddressFamily != AddressFamily.InterNetwork || ip != addr.ToString() ||
                !Local(Number(addr.GetAddressBytes(), 0))) return false;
            if (sampled < 0 || nowMilliseconds < sampled || nowMilliseconds - sampled >= 250) {
                accepted.Clear();
                sampled = nowMilliseconds;
                try { Learn(Neighbors()); }
                catch (DllNotFoundException) { return false; }
                catch (EntryPointNotFoundException) { return false; }
            }
            return accepted.Contains(ip);
        }
    }
}
