# Offline integration: use the production parser/director with simulated adapters,
# neighbor rows, clock and send delegates. No listener, UDP traffic or real DJ data.
$ErrorActionPreference = 'Stop'
$base = Join-Path $PSScriptRoot '../windows'
$source = @'
using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Collections.Generic;
namespace Gaslight {
    public static class SessionChecks {
        static int count;
        static void Check(bool ok, string message) {
            if(!ok) throw new Exception("FAILED: "+message);
            count++;
        }
        static string Frame(int n, int track) {
            return "v2|session|"+n+"|"+track+"|127|0|0|-1|64|-1|64|64";
        }
        public static int Run(string temp, string folder) {
            const string local="10.10.1.99", receiver="02:ca:fe:01:02:03", valid="10.10.1.51", old="10.10.1.52";
            const string nonce="0123456789abcdef12345678", query="FNMVISQ|"+nonce;
            var ip=IPAddress.Parse(local);
            var bytes=Encoding.ASCII.GetBytes(query);
            Check(Ports.ChallengeNonce(bytes,bytes.Length,ip,ip)==nonce,"unicast challenge");
            Check(Ports.ChallengeNonce(bytes,bytes.Length,IPAddress.Parse("10.10.1.255"),ip)==null,"broadcast challenge");
            foreach(var s in new[]{query.ToUpperInvariant(),query+"\n",query+"\0",query.Substring(1),
                    "FNMVIS1|"+nonce,query.Replace("a","g"),query.Replace("a"," ")}) {
                byte[] bad=Encoding.ASCII.GetBytes(s);
                Check(Ports.ChallengeNonce(bad,bad.Length,ip,ip)==null,"strict challenge");
            }
            File.WriteAllText(Path.Combine(temp,"BoothLan.ini"),"ReceiverMAC="+receiver+"\nDJMAC=02:12:34:56:78:90");
            var lan=BoothLan.Load(temp);
            var link=new BoothLan.Adapter {Mac=receiver,Index=5};
            lan.Adapters=()=>new[]{link};
            byte[] table=new byte[28];
            table[0]=1; table[4]=5; table[8]=6; table[24]=3;
            new byte[]{2,18,52,86,120,144}.CopyTo(table,12);
            IPAddress.Parse(valid).GetAddressBytes().CopyTo(table,20);
            lan.Neighbors=()=>table;
            var config=Setup.Load(folder);
            config.Bind="127.0.0.1"; config.MA="10.10.1.149"; config.DJs.Clear();
            config.Track=true; config.DJTrack=true; config.TrackCooldown=5;
            config.CheckLive(true);
            bool manualFailed=false;
            try { config.CheckLive(); } catch(FormatException) { manualFailed=true; }
            Check(manualFailed,"manual guard remains");
            config.DJs.Add(old);
            List<string> actions=new List<string>(), packets=new List<string>(), binds=new List<string>();
            var d=new Director(config,(syn,path,v)=>actions.Add(path+" "+v));
            var b=new BoothSession(lan,config,d.Data,x=>binds.Add(x),(dst,p)=>packets.Add(dst+" "+p));
            b.Refresh(0);
            b.Challenge(valid,nonce,100);
            Check(b.Address==null && packets.Count==0 && binds.Count==0,"initial offline wait");
            link.Addresses.Add(Tuple.Create(ip,IPAddress.Parse("255.255.255.0")));
            b.Refresh(2000); b.Refresh(2100);
            const string beacon="FNMVIS1|"+local+"|"+receiver;
            Check(b.Address==local && binds.Count==1 && packets.Count==1 && packets[0]=="10.10.1.255 "+beacon,"first directed beacon");
            b.Challenge(old,nonce,2101);
            Check(packets.Count==1,"no challenge reply to old IP");
            b.Challenge(valid,nonce,2102); b.Challenge(valid,nonce,2351);
            Check(packets.Count==2 && packets[1]==valid+" "+beacon+"|"+nonce,"approved reply and rate limit");
            b.Challenge(valid,nonce,2352);
            Check(packets.Count==3,"rate limit expires");
            Check(!b.Receive(old,"/fnm/dj",Frame(1,0),2400),"manual allowlist cannot authorize");
            Check(b.Receive(valid,"/fnm/dj",Frame(1,10),2401),"DJ data");
            Check(!config.DJs.Contains(valid) && config.DJs.Count==1 && config.DJs.Contains(old),"restore allowlist");
            d.Tick(2402);
            Check(actions.Count==0,"positive counter is baseline");
            config.PaletteRelay=true;
            Check(b.Receive(valid,"/fnm/palette","v1|session|relay|1|club|12|0|1",2450),"approved palette");
            table[12]=4;
            Check(!b.Receive(valid,"/fnm/palette","v1|session|relay|2|club|12|0|1",2700),"palette MAC reassignment");
            Check(!b.Receive(valid,"/fnm/dj",Frame(2,11),2701),"DJ MAC reassignment");
            table[12]=2; config.PaletteRelay=false;
            Check(b.Receive(valid,"/fnm/dj",Frame(2,11),3000),"first on-air change");
            d.Tick(3000);
            Check(d.SceneChanges==1 && actions.Count==2 && actions[0].StartsWith("/playlist/next") && actions[1]=="/playlist/play 1","one Next and Play");
            b.Refresh(4000);
            Check(packets.Count==4 && binds.Count==1,"two-second beacon without restart");
            link.Addresses.Clear();
            b.Refresh(6000); d.Tick(6010);
            Check(b.Address==null && binds[1]==null && !d.Tracking && actions.Count==2,"local timer remains running");
            link.Addresses.Add(Tuple.Create(IPAddress.Parse("10.10.1.101"),IPAddress.Parse("255.255.255.0")));
            b.Refresh(8000);
            Check(b.Address=="10.10.1.101" && binds.Count==3 && packets[4]=="10.10.1.255 FNMVIS1|10.10.1.101|"+receiver,"rebind");
            Check(b.Receive(valid,"/fnm/dj",Frame(3,22),8005),"reconnect");
            d.Tick(8010);
            Check(actions.Count==2 && !b.Receive(valid,"/fnm/dj",Frame(3,22),8011),"no replay on return");
            Check(b.Receive(valid,"/fnm/dj",Frame(4,23),8100),"next actual mix");
            d.Tick(8100);
            Check(actions.Count==4 && d.SceneChanges==2,"normal playback resumes");
            link.Addresses[0]=Tuple.Create(ip,IPAddress.Parse("255.255.255.0"));
            b.Refresh(10000);
            Check(b.Address==local && binds.Count==5 && binds[3]==null && binds[4]==local,"direct address change");
            b.Lost(10010,new SocketException((int)SocketError.AddressNotAvailable));
            b.Refresh(12009);
            Check(b.Address==null,"socket failure waits");
            b.Refresh(12010);
            Check(b.Address==local && actions.Count==4,"socket retry preserves timer");
            Check(!b.Receive(valid,"/fnm/ma","v1|testXT|1|club|1|0|3",12011),"DJ MAC cannot send direct XT feed");
            Check(b.Receive(config.MA,"/fnm/ma","v1|testXT|1|club|1|0|3",12012),"configured direct XT remains independent");
            Check(!b.Receive(valid,"/fnm/dj","bad",12013) && !config.DJs.Contains(valid),"invalid packet cleanup");
            return count;
        }
    }
}
'@
$temp = Join-Path ([IO.Path]::GetTempPath()) ('fnm-windows-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
try {
    $test = Join-Path $temp 'SessionChecks.cs'
    [IO.File]::WriteAllText($test,$source)
    $files = @('Setup.cs','BoothLan.cs','Inputs.cs','Director.cs','Mic.cs','Osc.cs','Show.cs') | ForEach-Object { Join-Path $base $_ }
    Add-Type -Path ($files + @($test))
    $result = [Gaslight.SessionChecks]::Run($temp,$base)
    Write-Output "PASS $result offline BoothSession checks"
} finally {
    [IO.Directory]::Delete($temp,$true)
}
