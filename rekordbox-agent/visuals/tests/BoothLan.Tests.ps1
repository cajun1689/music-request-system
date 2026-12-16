# Run from Windows PowerShell or pwsh. No active adapters, network traffic,
# external modules, admin rights or production configuration required.
$ErrorActionPreference = 'Stop'
$code = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../windows/BoothLan.cs')
$checks = @'
namespace Gaslight {
    public static class OfflineLanChecks {
        const string receiver = "02:ca:fe:00:00:01", dj = "02:ca:fe:00:00:02", other = "02:ca:fe:00:00:03";
        const string config = "# local adapter\r\nReceiverMAC=02-CA-FE-00-00-01\r\nDJMAC=02cafe000002, 02:ca:fe:00:00:04\n";
        const string me = "10.10.1.100", a = "10.10.1.90", b = "10.10.1.91";
        static int count;
        static void Check(bool condition, string reason) {
            if (!condition) throw new Exception("FAILED: " + reason);
            count++;
        }
        static BoothLan.Adapter Link(string mac, int index, string ip, string mask) {
            var result = new BoothLan.Adapter { Mac = mac, Index = index };
            result.Addresses.Add(Tuple.Create(IPAddress.Parse(ip), IPAddress.Parse(mask)));
            return result;
        }
        static byte[] Row(string ip, string mac, int index=3, int type=3, int length=6) {
            var row = new byte[24];
            BitConverter.GetBytes(index).CopyTo(row, 0);
            BitConverter.GetBytes(length).CopyTo(row, 4);
            PhysicalAddress.Parse(mac.Replace(":","").ToUpperInvariant()).GetAddressBytes().CopyTo(row, 8);
            IPAddress.Parse(ip).GetAddressBytes().CopyTo(row, 16);
            BitConverter.GetBytes(type).CopyTo(row, 20);
            return row;
        }
        static byte[] Table(params byte[][] rows) {
            byte[] data = new byte[4 + rows.Length*24];
            BitConverter.GetBytes(rows.Length).CopyTo(data, 0);
            for(int i=0; i<rows.Length; i++) rows[i].CopyTo(data, 4+i*24);
            return data;
        }

        public static int Run(string folder) {
            count = 0;
            string path = Path.Combine(folder, "BoothLan.ini");
            Check(BoothLan.Load(folder) == null, "absent opt-in file");
            foreach (string s in new [] {
                "", "ReceiverMAC="+receiver, "DJMAC="+dj, config + "djmac="+other,
                config+"ReceiverMAC="+receiver, config+"Extra=1", config+"invalid",
                config.Replace("02cafe000002", receiver), config.Replace("02cafe000002","02-CA-FE-00-00-04"),
                config.Replace("02cafe000002",""), config.Replace("02cafe000002","0-2caf-e000002"),
                config.Replace("02cafe000002","00:00:00:00:00:00"), config.Replace("02cafe000002","ff:ff:ff:ff:ff:ff"),
                config.Replace("02cafe000002","01:01:01:01:01:02"), config.Replace("02cafe000002","DJ-ADDRESS"),
                config.Replace("02cafe000002","02:ca-fe:00:00:01"), config+new string(' ',4097)
            }) {
                File.WriteAllText(path, s);
                bool bad = false;
                try { BoothLan.Load(folder); } catch (FormatException) { bad=true; }
                Check(bad, "malformed config accepted: "+s.Trim());
            }
            File.WriteAllText(path,config);
            var lan=BoothLan.Load(folder);
            Check(lan.ReceiverMac==receiver && lan.Bind==null && lan.Broadcast==null, "parse only");
            int reads=0;
            byte[] table=Table(Row(a,dj));
            lan.Neighbors=delegate {reads++; return table;};
            var links=new List<BoothLan.Adapter>();
            lan.Adapters=delegate {return links;};
            Check(!lan.Refresh() && !lan.Approved(a,0) && reads==0, "unplugged");
            links.Add(Link(other,8,me,"255.255.255.0"));
            Check(!lan.Refresh(), "wrong Ethernet MAC");
            var nic=Link(receiver,3,me,"255.255.255.128");
            links.Add(nic);
            nic.Addresses.Add(Tuple.Create(IPAddress.Parse("169.254.1.2"),IPAddress.Parse("255.255.0.0")));
            Check(lan.Refresh() && lan.Bind==me && lan.Broadcast=="10.10.1.127", "first lease /25");
            foreach (string bad in new [] {null,"","::1","10.10.1.090","10.10.1.0",me,"10.10.1.127","10.10.1.130","10.10.2.90"})
                Check(!lan.Approved(bad,1) && reads==0, "invalid/off-link source "+bad);
            Check(lan.Approved(a,10) && reads==1 && !lan.Approved(b,20) && reads==1,"selected interface");
            table=Table(Row(a,other));
            Check(lan.Approved(a,259) && reads==1 && !lan.Approved(a,260) && reads==2, "bounded cache");
            table=Table(Row(a,dj,4),Row(b,dj,3,4));
            Check(!lan.Approved(a,510) && lan.Approved(b,510), "DJ moved, other interface ignored");
            table=Table(Row(a,"02:ca:fe:00:00:04"));
            Check(lan.Approved(a,0), "alternate approved DJ, clock reset");
            long now = 0;
            foreach (byte[] raw in new byte[][] {
                null, new byte[2], new byte[]{1,0,0,0},Table(), Table(Row(a,dj,3,2)),
                Table(Row(a,dj,3,3,5)), Table(Row(a,dj,9)), Table(Row(a,other)),
                Table(Row(a,dj),Row(a,dj)),Table(Row(a,dj),Row(a,other)),Table(Row(a,other),Row(a,dj)),
                Table(Row(a,dj),Row(b,dj)),Table(Row(b,dj),Row(a,dj))
            }) {
                now+=250; table=raw;
                Check(!lan.Approved(a,now) && !lan.Approved(b,now),"missing or conflicting neighbor");
            }
            table=Table(Row(a,dj)); now+=250;
            Check(lan.Approved(a,now),"recovery after conflict");
            links.Add(Link(receiver,9,b,"255.255.255.0"));
            Check(!lan.Refresh() && lan.Bind==null && lan.Broadcast==null && !lan.Approved(a,now),"ambiguous NIC");
            links.RemoveAt(2);
            nic.Addresses.Add(Tuple.Create(IPAddress.Parse(b),IPAddress.Parse("255.255.255.0")));
            Check(!lan.Refresh() && lan.Bind==null,"ambiguous IPv4");
            foreach (string ip in new[]{"1.1.1.1","169.254.1.1","10.10.1.0","10.10.1.255","127.0.0.1","172.32.0.1","192.169.0.1"}) {
                links[1]=Link(receiver,3,ip,"255.255.255.0");
                Check(!lan.Refresh(), "invalid bind "+ip);
            }
            foreach (string mask in new[]{"255.0.255.0","255.255.255.254","255.255.255.255","0.0.0.0"}) {
                links[1]=Link(receiver,3,me,mask);
                Check(!lan.Refresh(), "invalid mask "+mask);
            }
            links[1]=Link(receiver,3,me,"255.255.255.0");
            Check(lan.Refresh() && lan.Approved(a,now), "reconnect");
            links[1]=Link(receiver,3,"10.10.1.101","255.255.255.0");
            table=Table(Row(a,other));
            Check(lan.Refresh() && lan.Bind=="10.10.1.101" && !lan.Approved(a,now), "lease change invalidates cache");
            links[1]=Link(receiver,3,"172.16.8.105","255.255.252.0");
            Check(lan.Refresh() && lan.Broadcast=="172.16.11.255","non-octet subnet");
            links[1]=Link(receiver,3,"192.168.1.6","255.255.255.252");
            Check(lan.Refresh() && lan.Broadcast=="192.168.1.7","/30");
            return count;
        }
    }
}
'@
Add-Type -TypeDefinition ($code + [Environment]::NewLine + $checks)
$temp = Join-Path ([IO.Path]::GetTempPath()) ('fnm-booth-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
try {
    $result = [Gaslight.OfflineLanChecks]::Run($temp)
    Write-Output "PASS $result offline BoothLan checks"
} finally {
    [IO.Directory]::Delete($temp, $true)
}
