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
        public readonly HashSet<string> DJs = new HashSet<string>();
        public int ArenaPort, SynPort, AudioPort, EqLayer, ExtraLayer, OverlayLayer, Center, Deadband, SmoothingMs, TrackCooldown;
        public double FadeSeconds, FxCap, BoostCap, ThresholdDb;
        public bool Track, BeatFX, Energy, AutoPeak;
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
            var used = new HashSet<string>();
            foreach(string s in Colors)
                Check(s=="" || (Regex.IsMatch(s,@"^/composition/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+$") &&
                    !Regex.IsMatch(s,@"/(?:connect|disconnectall|clear|bypass|remove|solo|transport|audio|video/opacity|speed)(?:/|$)",RegexOptions.IgnoreCase) && used.Add(s)), "use unique absolute color picker paths");
            FadeSeconds=Value("FadeSeconds",0,10); Center=Num("Center",48,80); Deadband=Num("Deadband",0,12);
            SmoothingMs=Num("SmoothingMs",30,600); BoostCap=Value("BoostCap",0,1); FxCap=Value("FxCap",0,1);
            BeatFX=Toggle("BeatFX"); Energy=Toggle("Energy"); AutoPeak=Toggle("AutoPeak");
            string play=Get("Playlist"); Check(play=="Track" || play=="Audio","Playlist must be Audio or Track");
            Track=play=="Track"; TrackCooldown=Num("TrackCooldown",5,180);
            TrackList=Get("TrackList");BackupList=Get("BackupList");
            Check((TrackList=="")== (BackupList=="") && (TrackList=="" || TrackList!=BackupList),"playlist names");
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
        public void CheckLive() {
            Check(OnLan(Bind),"enter a private PC address for Live");
            Check(EqLayer+ExtraLayer+OverlayLayer>0 || Track || Array.Exists(Colors,x=>x!=""), "no outputs assigned");
            Check(!Track || DJs.Count>0, "Track requires DJ allowlist");
            Check(EqLayer==0 || DJs.Count>0 || (Energy && AudioPort>0), "set DJ to the approved Mac address for EQ");
            Check((!AutoPeak && !Energy) || AudioPort>0,"audio analysis requires AudioPort");
        }
        public static Setup Load(string folder) {
            return new Setup(File.ReadAllText(Path.Combine(folder,"Gaslight.ini")), File.ReadAllText(Path.Combine(folder,"Palettes.txt")));
        }
    }
}
