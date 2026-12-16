using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text.RegularExpressions;

namespace Gaslight {
    public class Setup {
        public string Bind, MA, MicDevice, TrackList, BackupList;
        public string[] Colors;
        public bool PaletteRelay;
        public string ColorMix;
        public double ColorStrength;
        public readonly uint[][] Flows = new uint[17][];
        public readonly string[] FlowNames = new string[17];
        public readonly HashSet<string> DJs = new HashSet<string>();
        public int ArenaPort, SynPort, AudioPort, EqLayer, ExtraLayer, OverlayLayer, Center, Deadband, SmoothingMs, TrackCooldown;
        public double FadeSeconds, FxCap, BoostCap, ThresholdDb;
        public bool Track, DJTrack, BeatFX, Energy, AutoPeak;
        public readonly uint[][] RGB = new uint[29][];
        public readonly string[] Names = new string[29];
        readonly Dictionary<string,string> fields = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);

        static void Check(bool ok, string issue) {
            if (!ok) throw new FormatException("Check Gaslight.ini or palette data: " + issue);
        }
        string Get(string key) {
            string s;
            Check(fields.TryGetValue(key, out s), "missing " + key);
            fields.Remove(key);
            return s;
        }
        int Num(string key, int min, int max) {
            int n;
            Check(int.TryParse(Get(key), NumberStyles.Integer, CultureInfo.InvariantCulture, out n) && n >= min && n <= max, key);
            return n;
        }
        double Value(string key, double min, double max) {
            double v;
            Check(double.TryParse(Get(key), NumberStyles.Float, CultureInfo.InvariantCulture, out v) && v >= min && v <= max, key);
            return v;
        }
        bool Toggle(string key) {
            bool b;
            Check(bool.TryParse(Get(key), out b), key);
            return b;
        }
        static bool OnLan(string s) {
            IPAddress a;
            if (!IPAddress.TryParse(s, out a) || a.ToString()!=s) return false;
            byte[] b = a.GetAddressBytes();
            return b.Length==4 && b[3]!=0 && b[3]!=255 && (b[0]==10 || b[0]==192 && b[1]==168 || b[0]==172 && b[1]>=16 && b[1]<32);
        }
        public Setup(string config, string palettes) {
            foreach (string line in config.Split('\n')) {
                string s=line.Trim();
                if (s=="" || s.StartsWith("#")) continue;
                int pos = s.IndexOf('=');
                Check(pos>0,"expected key=value");
                string key=s.Substring(0,pos).Trim(), val=s.Substring(pos+1).Trim();
                Check(!fields.ContainsKey(key) && val.Length<=180 && !Regex.IsMatch(val,@"[\x00-\x1F]"), key);
                fields.Add(key,val);
            }
            Bind=Get("Bind"); MA=Get("MA");
            Check((Bind=="127.0.0.1" || OnLan(Bind)) && OnLan(MA) && MA!=Bind,"Bind or MA");
            string dj=Get("DJ");
            if (dj!="") foreach(string item in dj.Split(',')) {
                string ip=item.Trim();
                Check(OnLan(ip) && ip!=MA && ip!=Bind && DJs.Add(ip), "DJ address " + ip);
            }
            ArenaPort=Num("ArenaPort",1024,65535); SynPort=Num("SynPort",1024,65535); AudioPort=Num("AudioPort",0,65535);
            Check((AudioPort==0 || AudioPort>=1024) && new HashSet<int>{9160,ArenaPort,SynPort,AudioPort}.Count==4, "ports must be different");
            EqLayer=Num("EqLayer",0,128); ExtraLayer=Num("ExtraLayer",0,128); OverlayLayer=Num("OverlayLayer",0,128);
            var layers = new HashSet<int>();
            foreach(int i in new int[]{EqLayer,ExtraLayer,OverlayLayer}) Check(i==0 || layers.Add(i),"use different layers");
            Colors = new string[]{Get("Color1"),Get("Color2"),Get("Color3")};
            PaletteRelay=fields.ContainsKey("PaletteRelay") && Toggle("PaletteRelay");
            ColorMix=fields.ContainsKey("ColorMix") ? Get("ColorMix") : "";
            ColorStrength=fields.ContainsKey("ColorStrength") ? Value("ColorStrength",0.01,1) : 0.65;
            if(PaletteRelay) {
                Array.Resize(ref Colors,6);
                for(int i=3;i<6;i++) Colors[i]=fields.ContainsKey("Color"+(i+1)) ? Get("Color"+(i+1)) : "";
            } else Check(ColorMix=="","Enable PaletteRelay before assigning ColorMix");
            var used = new HashSet<string>();
            foreach(string s in Colors)
                Check(s=="" || (Regex.IsMatch(s,@"^/composition/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+$") &&
                    !Regex.IsMatch(s,@"/(?:connect|disconnectall|clear|bypass|remove|solo|transport|audio|video/opacity|speed)(?:/|$)",RegexOptions.IgnoreCase) && used.Add(s)), "use unique absolute color picker paths");
            FadeSeconds=Value("FadeSeconds",0,10); Center=Num("Center",48,80); Deadband=Num("Deadband",0,12);
            SmoothingMs=Num("SmoothingMs",30,600); BoostCap=Value("BoostCap",0,1); FxCap=Value("FxCap",0,1);
            BeatFX=Toggle("BeatFX"); Energy=Toggle("Energy"); AutoPeak=Toggle("AutoPeak");
            string play=Get("Playlist");
            DJTrack=play=="DJTrack";
            Check(play=="Track" || play=="Audio" || DJTrack,"Playlist must be Audio, Track or DJTrack");
            Track=play=="Track" || DJTrack; TrackCooldown=Num("TrackCooldown",5,180);
            TrackList=Get("TrackList");BackupList=Get("BackupList");
            Check((TrackList=="")== (BackupList=="") && (TrackList=="" || TrackList!=BackupList),"playlist names");
            if(PaletteRelay) {
                // A local effect on a single numbered clip. Never address global, layer,
                // clip opacity, a relative selection, clip transport or audio.
                var match=Regex.Match(ColorMix,@"\A(/composition/layers/[1-9]\d*/clips/[1-9]\d*/video/effects/[A-Za-z0-9_-]+/)(?:effect/)?opacity\z");
                Check(DJTrack && match.Success && Colors[0]!="","PaletteRelay requires DJTrack, clip effect ColorMix and Color1");
                string prefix=match.Groups[1].Value;
                bool gap=false;
                foreach(string address in Colors) {
                    if(address=="") { gap=true; continue; }
                    Check(!gap && address.StartsWith(prefix,StringComparison.Ordinal) &&
                        Regex.IsMatch(address.Substring(prefix.Length),@"\A(?:effect/)?(?:[a-z0-9_-]*colou?r[a-z0-9_-]*|(?:colou?rs|palette)/[1-9]\d*(?:/colou?r)?)\z",RegexOptions.IgnoreCase),
                        "Use consecutive color pickers belonging to the same clip effect as ColorMix");
                }
            }
            if(DJTrack) {
                Check(TrackList=="" && BackupList=="","DJTrack uses the current playlist. Clear TrackList and BackupList");
                Check(EqLayer+ExtraLayer+OverlayLayer==0 && (PaletteRelay || used.Count==0),
                    "DJTrack requires all layers at 0 and unassigned colors unless PaletteRelay is enabled");
            }
            MicDevice=Get("MicDevice"); ThresholdDb=Value("ThresholdDb",-80,0);
            foreach (string key in fields.Keys) throw new FormatException("Unknown entry: "+key);
            foreach (string line in palettes.Split('\n')) {
                if (line.Trim().Length==0 || line.StartsWith("#")) continue;
                string[] row=line.Trim().Split('|');
                Check(row.Length==5, "palette row");
                int n=int.Parse(row[0], CultureInfo.InvariantCulture);
                Check(n>0 && n<=28 && Names[n]==null, "duplicate palette ID");
                Names[n]=row[1]; RGB[n]=new uint[3];
                for(int j=0;j<3;j++) {
                    Check(Regex.IsMatch(row[j+2],@"^[0-9A-F]{6}$"),"RGB");
                    RGB[n][j]=Convert.ToUInt32(row[j+2]+"FF",16);
                }
            }
            for(int i=1;i<=28;i++) Check(Names[i]!=null, "missing palette " +i);
        }
        public void LoadFlows(string flows) {
            foreach(string line in flows.Split('\n')) {
                if(line.Trim().Length==0 || line.StartsWith("#")) continue;
                string[] row=line.Trim().Split('|');
                Check(row.Length>=4 && row.Length<=8 && row[1].Trim()!="", "flow row");
                int n=int.Parse(row[0], CultureInfo.InvariantCulture);
                Check(n>=1 && n<=16 && FlowNames[n]==null,"duplicate or unknown flow");
                FlowNames[n]=row[1]; Flows[n]=new uint[row.Length-2];
                for(int i=2;i<row.Length;i++) {
                    Check(Regex.IsMatch(row[i],@"^[0-9A-F]{6}$"),"flow RGB");
                    Flows[n][i-2]=Convert.ToUInt32(row[i]+"FF",16);
                }
            }
            for(int i=1;i<=16;i++) Check(FlowNames[i]!=null,"missing flow "+i);
        }
        public void CheckLive() { CheckLive(false); }
        public void CheckLive(bool automatic) {
            if(PaletteRelay) for(int i=1;i<=16;i++) Check(Flows[i]!=null,"load Flows.txt before palette matching");
            Check(automatic || OnLan(Bind),"enter a private PC address for Live");
            Check(EqLayer+ExtraLayer+OverlayLayer>0 || Track || Array.Exists(Colors,x=>x!=""), "no outputs assigned");
            Check(automatic || !Track || DJs.Count>0, "Track requires DJ allowlist");
            Check(automatic || EqLayer==0 || DJs.Count>0 || (Energy && AudioPort>0), "set DJ to the approved Mac address for EQ");
            Check((!AutoPeak && !Energy) || AudioPort>0,"audio analysis requires AudioPort");
        }
        public static Setup Load(string folder) {
            Setup cfg=new Setup(File.ReadAllText(Path.Combine(folder,"Gaslight.ini")), File.ReadAllText(Path.Combine(folder,"Palettes.txt")));
            if(cfg.PaletteRelay) cfg.LoadFlows(File.ReadAllText(Path.Combine(folder,"Flows.txt")));
            return cfg;
        }
    }
}
