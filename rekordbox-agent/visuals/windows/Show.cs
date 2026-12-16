using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Globalization;
using System.Net.Sockets;

namespace Gaslight {
    // Only this path follows DJ hardware. Direct XT data keeps its configured IP.
    // One receiver thread runs Refresh, Receive, Challenge and the director.
    internal sealed class BoothSession {
        readonly BoothLan lan;
        readonly Setup cfg;
        readonly Inputs data;
        readonly Action<string> bind;
        readonly Action<string,string> send;
        long refreshAt, replyAt;
        public string Address {get; private set;}
        public string Status {get; private set;}

        internal BoothSession(BoothLan lan, Setup cfg, Inputs data, Action<string> bind, Action<string,string> send) {
            this.lan=lan; this.cfg=cfg; this.data=data; this.bind=bind; this.send=send;
        }
        void Reset() {
            // Keep sequence numbers and retired sessions. Reconnect establishes a
            // new baseline, so missing mixes cannot advance Synesthesia on return.
            data.DJ.Last=data.MA.Last=data.Relay.Last=-100000;
            data.ChangedTrack=false; data.DJBaseline=true; data.RelayDJ="";
            Address=null;
            bind(null);
        }
        internal void Lost(long now, SocketException ex) {
            Reset();
            Status="retrying UDP 9160 ("+ex.SocketErrorCode+")";
            refreshAt=now+2000;
        }
        string Beacon() {return "FNMVIS1|"+Address+"|"+lan.ReceiverMac;}
        internal void Refresh(long now) {
            if(now<refreshAt) return;
            refreshAt=now+2000;
            bool available=lan.Refresh();
            if(!available || lan.Bind==cfg.MA) {
                if(Address!=null) Reset();
                Status=available?"address conflicts with MA":"waiting for wired Ethernet";
                return;
            }
            if(Address!=lan.Bind) {
                if(Address!=null) Reset();
                bind(lan.Bind);
                Address=lan.Bind;
            }
            Status="MAC "+lan.ReceiverMac;
            send(lan.Broadcast,Beacon());
        }
        // Ports has already checked the literal query and unicast destination.
        internal void Challenge(string ip,string nonce,long now) {
            if(Address==null || ip==cfg.MA || now<replyAt || !lan.Approved(ip,now)) return;
            replyAt=now+250;
            send(ip,Beacon()+"|"+nonce);
        }
        internal bool Receive(string ip,string path,object value,long now) {
            if(path!="/fnm/dj" && path!="/fnm/palette") return data.Input(ip,path,value,now);
            if(Address==null || ip==cfg.MA || !lan.Approved(ip,now)) {data.Rejected++; return false;}
            bool added=cfg.DJs.Add(ip);
            try { return data.Input(ip,path,value,now); }
            finally { if(added) cfg.DJs.Remove(ip); }
        }
    }

    public static class Show {
        static volatile bool done;
        static string Band(int v) {return v<0?"--":v.ToString();}
        static string Source(Feed feed,long t) {
            return feed.Alive(t)?feed.IP+"  #"+feed.Sequence+"   "+(t-feed.Last)+" ms":"waiting";
        }
        static string Meter(Director d,int band) {
            return String.Format("{0,3}     {1,3:F0}%    {2,3:F0}%",Band(d.Data.EQ[band]),100*d.Value(band+1),100*d.Value(band+4));
        }
        static void Panel(Setup cfg,Director d,long t,bool live,string mic,BoothSession booth) {
            if(Console.IsOutputRedirected) return;
            Inputs a=d.Data;
            string[] rows={
                " FNM   /   GASLIGHT   "+(cfg.PaletteRelay?"Synesthesia + color   ":cfg.DJTrack?"Synesthesia only   ":"")+(live?"LIVE   Local OSC":booth==null?"MONITOR   No output":"MONITOR   Discovery only"),
                " "+(booth==null?cfg.Bind:booth.Address??"offline")+"  UDP 9160        Show: "+d.State.ToUpperInvariant()+"     "+(cfg.DJTrack?"PLAYLIST TIMER + MIXES":d.Tracking?"TRACK MODE":"LOCAL PLAYLIST"),
                booth==null?"":" Auto MAC mode   "+booth.Status,
                cfg.PaletteRelay?" XT via Bridge   "+Source(a.Relay,t):" grandMA3 XT     "+Source(a.MA,t),
                cfg.PaletteRelay?" Clip color      "+d.ColorState:" Active palette  "+a.Palette+"  "+(cfg.Names[a.Palette]??"-")+"     Flow "+a.Flow+"    Look "+a.Look,
                " DJ Bridge       "+Source(a.DJ,t),
                " Track counter   "+a.Track+"     BPM "+a.BPM.ToString("F1")+"     Beat FX "+a.FX+"    Depth "+a.Depth,
                " Synesthesia     "+(t-a.LevelAt>500?"No level data":a.Level.ToString("P0")+" level")+"      MC "+mic,
                "",
                " A9 EQ         RAW       CUT    BOOST   |   Unknown knobs show --",
                " LOW           "+Meter(d,0),
                " MID           "+Meter(d,1),
                " HIGH          "+Meter(d,2),
                "",
                " Scenes "+d.SceneChanges+"    "+(live?"OSC sends ":"OSC preview ")+d.Sent+"    Ignored "+a.Rejected+"    Errors "+d.Faults,
                " "+d.LastError,
                " B  Bypass/resume    A  Announce    P  Peak    C  Closing    N  Normal",
                " Q  Release and quit    |    Audio and lighting are never controlled"
            };
            try {
                int w=Math.Max(1,Math.Min(Console.WindowWidth-1,108));
                for(int i=0;i<rows.Length && i<Console.WindowHeight-1;i++) {
                    Console.SetCursorPosition(0,i);
                    Console.ForegroundColor=i==0?(live?ConsoleColor.Yellow:ConsoleColor.Cyan):
                        i==15?ConsoleColor.Red:i==10||i==11||i==12?ConsoleColor.Green:ConsoleColor.Gray;
                    Console.Write(rows[i].PadRight(w).Substring(0,w));
                }
                Console.ResetColor();
            } catch(IOException) {} catch(ArgumentOutOfRangeException) {}
        }

        public static void Demo(Setup cfg) {
            // In-memory simulation. Never instantiate sockets, microphones or a process for other apps.
            cfg.EqLayer=1; cfg.ExtraLayer=2; cfg.OverlayLayer=3; cfg.Track=true; cfg.DJTrack=false; cfg.TrackCooldown=20;
            cfg.TrackList=cfg.BackupList="";
            cfg.BeatFX=true; cfg.Energy=true; cfg.DJs.Add("10.10.1.72");
            Director d=new Director(cfg,(syn,path,v)=>{Osc.Encode(path,v);});
            Console.WriteLine("FNM   /   OFFLINE REHEARSAL     No network or hardware");
            Console.WriteLine("seconds    mode             color           low   mid  high    playlist");
            for(int i=0;i<=680;i++) {
                int sec=i/10, t=i*100;
                string state=sec<30?"opening|12|0|0":sec<40?"club|1|0|8":sec<51?"club|3|0|9":sec<61?"club|16|0|10":sec<65?"white|12|0|0":"stop|0|0|0";
                d.Data.Input(cfg.MA,"/fnm/ma","v1|testXT|"+(i+1)+"|"+state,t);
                if(sec<55) {
                    string low=sec>=31&&sec<35?"0":"64",mid=sec>=35&&sec<40?"0":"64",high=sec>=40&&sec<44?"0":"64";
                    d.Data.Input("10.10.1.72","/fnm/dj","v2|booth|"+(i+1)+"|"+(sec<51?1:2)+"|128|0|0|-1|"+low+"|-1|"+mid+"|"+high,t);
                }
                d.Mic=sec>=46&&sec<49;
                d.Tick(t);
                if(i%10==9 && Array.IndexOf(new int[]{0,29,30,32,36,41,44,47,51,54,59,62,66},sec)>=0)
                    Console.WriteLine("{0,5}      {1,-16} {2,-15} {3,3:F0}% {4,3:F0}% {5,3:F0}%    {6}",sec,d.State,cfg.Names[d.Data.Palette]??"-",d.Value(1)*100,d.Value(2)*100,d.Value(3)*100,d.Tracking?"track":"local");
            }
            d.Stop(69000);
            if(d.SceneChanges!=1 || d.Faults!=0 || d.Tracking || d.Sent==0) throw new InvalidOperationException("Demo state check failed");
            Console.WriteLine("PASS   Opening, EQ sweeps, announcement, scene change, fallback, white and stop.");
        }
        // Intentional local rehearsal. No LAN listener, mixer, Arena or console access.
        static void TestPlaylist(Setup cfg) {
            if(!cfg.DJTrack) throw new ArgumentException("Set Playlist=DJTrack to test the selected Synesthesia playlist.");
            cfg.CheckLive();
            string source=new System.Collections.Generic.List<string>(cfg.DJs)[0];
            using(var socket=new System.Net.Sockets.UdpClient(new System.Net.IPEndPoint(System.Net.IPAddress.Loopback,0))) {
                socket.Connect(System.Net.IPAddress.Loopback,cfg.SynPort);
                Director d=new Director(cfg,(syn,path,v)=>{
                    if(!syn || (path!="/playlist/play" && path!="/playlist/next")) throw new InvalidOperationException("Unexpected test command");
                    byte[] msg=Osc.Encode(path,v);
                    socket.Send(msg,msg.Length);
                    Console.WriteLine("Sent to Synesthesia  "+path+" "+v);
                });
                var clock=Stopwatch.StartNew();
                Console.WriteLine("One simulated track change. Check for one new scene and a running countdown.");
                int sequence=0;
                try {
                    while(clock.ElapsedMilliseconds<9500) {
                        long ms=clock.ElapsedMilliseconds;
                        if(ms<5000 && ms>=sequence*1000L) {
                            int track=sequence==0?0:1;
                            if(!d.Data.Input(source,"/fnm/dj","v2|Check|"+(++sequence)+"|"+track+"|126|0|0|-1|-1|-1|-1|-1",ms))
                                throw new InvalidOperationException("Unexpected test input failure");
                        }
                        d.Tick(ms);
                        Thread.Sleep(35);
                    }
                    if(d.SceneChanges!=1 || d.Tracking || d.Faults>0) throw new InvalidOperationException("Check playlist and press Play to restore timed playback.");
                    Console.WriteLine("One Next and Play sent. Check that the Synesthesia timer is counting down.");
                } finally {
                    d.Stop(clock.ElapsedMilliseconds);
                }
            }
        }
        public static int Run(string folder,string mode) {
            done=false;
            try {
                Thread.CurrentThread.CurrentCulture=CultureInfo.InvariantCulture;
                if(mode=="devices") { foreach(string name in McInput.Devices()) Console.WriteLine(name);return 0; }
                Setup cfg=Setup.Load(folder);
                if(mode=="demo") { Demo(cfg); return 0; }
                if(mode=="playlist-test") { TestPlaylist(cfg); return 0; }
                if(mode!="monitor" && mode!="live") throw new ArgumentException("Use monitor, demo, devices or live.");
                bool live=mode=="live";
                BoothLan lan=BoothLan.Load(folder);
                if(live) cfg.CheckLive(lan!=null);
                if(lan==null && cfg.Bind=="127.0.0.1") throw new ArgumentException("Set Bind in Gaslight.ini to this PC's private IPv4. Demo works without setup.");
                var clock=Stopwatch.StartNew();
                using(Ports p=new Ports(cfg.Bind,9160,cfg.ArenaPort,cfg.SynPort,cfg.AudioPort,live,lan!=null)){
                    Director d=new Director(cfg,p.Send);
                    McInput mic=null;
                    string note="off";
                    long next=0, panel=0;
                    if(cfg.MicDevice!=""){
                        try { mic=new McInput(cfg.MicDevice,cfg.ThresholdDb); }
                        catch(Exception ex){note=ex.Message;}
                    }
                    ConsoleCancelEventHandler cancel=delegate(object sender,ConsoleCancelEventArgs ev){ev.Cancel=true;done=true;};
                    Console.CancelKeyPress+=cancel;
                    try {
                        if(!Console.IsOutputRedirected) Console.Clear();
                        Action<string,string,object> receive=(ip,path,val)=>{ d.Data.Input(ip,path,val,clock.ElapsedMilliseconds); };
                        BoothSession booth=null;
                        if(lan!=null) {
                            booth=new BoothSession(lan,cfg,d.Data,p.BindLan,p.SendBeacon);
                            p.Challenge=(ip,nonce)=>booth.Challenge(ip,nonce,clock.ElapsedMilliseconds);
                            receive=(ip,path,val)=>booth.Receive(ip,path,val,clock.ElapsedMilliseconds);
                        }
                        while(!done){
                            if(booth==null) p.Poll(receive);
                            else {
                                try { booth.Refresh(clock.ElapsedMilliseconds); p.Poll(receive); }
                                catch(SocketException e) { booth.Lost(clock.ElapsedMilliseconds,e); }
                            }
                            long t=clock.ElapsedMilliseconds;
                            if(t>=next) {
                                if(!Console.IsInputRedirected && Console.KeyAvailable) {
                                    switch(Console.ReadKey(true).Key) {
                                        case ConsoleKey.Q:done=true;continue;
                                        case ConsoleKey.B:d.Bypass=!d.Bypass;break;
                                        case ConsoleKey.A:d.Announce=!d.Announce;break;
                                        case ConsoleKey.P:d.Peak=!d.Peak;d.Closing=false;break;
                                        case ConsoleKey.C:d.Closing=!d.Closing;d.Peak=false;break;
                                        case ConsoleKey.N:d.Peak=d.Closing=d.Announce=false;break;
                                    }
                                }
                                if(mic!=null) {
                                    try { d.Mic=mic.Poll(); note=mic.Error??(d.Mic?"active":"ready"); }
                                    catch(Exception ex){ d.Mic=false; note=ex.Message; mic.Dispose();mic=null; }
                                }
                                d.Tick(t); next=t+35;
                            }
                            if(t>=panel) {Panel(cfg,d,t,live,note,booth);panel=t+150;}
                            Thread.Sleep(5);
                        }
                    } finally {
                        d.Stop(clock.ElapsedMilliseconds);
                        Console.CancelKeyPress-=cancel;
                        if(mic!=null) mic.Dispose();
                    }
                }
                Console.WriteLine("\nVisual control released."); return 0;
            } catch(Exception ex){Console.Error.WriteLine("Gaslight: "+ex.Message);return 1;}
        }
        public static int Main(string[] args) {
            return Run(Directory.GetCurrentDirectory(),args.Length==0?"monitor":args[0]);
        }
    }
}
