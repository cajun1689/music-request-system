using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Gaslight {
    // Keep one sender per role. A late packet from a retired session cannot reclaim it.
    public class Feed {
        public string Session="", IP="";
        public int Sequence;
        public long Last=-100000;
        public bool First;
        readonly Queue<string> retired = new Queue<string>();
        public bool Alive(long t) { return t-Last < 3800 && Session!=""; }
        public bool Accept(string ip, string session, int n, long t) {
            First = !Alive(t);
            if (Session!=session || IP!=ip) {
                if (Alive(t) || retired.Contains(session)) return false;
                if (Session!="") { retired.Enqueue(Session); if(retired.Count>64) retired.Dequeue(); }
                Session=session; IP=ip; Sequence=0;
            }
            if(n<=Sequence) return false;
            Sequence=n; Last=t;
            return true;
        }
    }

    public class Inputs {
        readonly Setup cfg;
        public readonly Feed MA=new Feed(), DJ=new Feed();
        public string Mode="hold";
        // Relayed cues never modify MA state, track gates or DJ freshness.
        public readonly Feed Relay=new Feed();
        public string RelayDJ="", RelayMode="hold";
        public int RelayPalette, RelayFlow;
        public bool HasColor(long t) {
            return cfg.PaletteRelay && DJ.Alive(t) && Relay.Alive(t)
                && RelayDJ==DJ.Session && DJ.IP==Relay.IP;
        }
        public int Palette, Flow, Look, Track, FX, Depth, Effect=-1, Cross=-1;
        public double BPM;
        public int[] EQ = {-1,-1,-1};
        public long LastKnown=-100000;
        public bool ChangedTrack, DJBaseline, MAHold;
        public int Rejected;
        public double Level, Bass, Hit;
        public long LevelAt=-100000, BassAt=-100000, HitAt=-100000;
        static readonly Regex ID=new Regex(@"\A[a-zA-Z0-9]{1,32}\z");
        public Inputs(Setup settings) { cfg=settings; }
        static int Integer(string field,int min,int max) {
            int v;
            if (!int.TryParse(field,NumberStyles.AllowLeadingSign,CultureInfo.InvariantCulture,out v) ||
                v<min || v>max || v.ToString(CultureInfo.InvariantCulture)!=field) throw new FormatException();
            return v;
        }
        public bool Input(string ip,string path,object value,long t) {
            if(ip=="127.0.0.1" && value is float && path.StartsWith("/audio/",StringComparison.Ordinal)){
                float f=(float)value;
                if(!(f>=0 && f<=1)) return false;
                switch (path) {
                    case "/audio/level/all": Level=f; LevelAt=t; return true;
                    case "/audio/level/bass": Bass=f; BassAt=t; return true;
                    case "/audio/hits/bass": Hit=f; HitAt=t; return true;
                    default: return false;
                }
            }
            try { if(Parse(ip,path,value as string,t)) return true; }
            catch(FormatException) {}
            Rejected++;
            return false;
        }
        bool Parse(string ip,string path,string raw,long t) {
            if(raw==null || raw.Length>180) return false;
            string[] p=raw.Split('|');
            if(p.Length<3 || !ID.IsMatch(p[1])) return false;
            if(path=="/fnm/palette") {
                if(!cfg.PaletteRelay || p.Length!=8 || p[0]!="v1" || !ID.IsMatch(p[2]) ||
                    !DJ.Alive(t) || DJ.IP!=ip || DJ.Session!=p[1]) return false;
                int seq=Integer(p[3],1,int.MaxValue);
                int palette=Integer(p[5],0,28), flow=Integer(p[6],0,16);
                int look=Integer(p[7],0,35);
                switch(p[4]) {
                    case "club": if(palette==0 && flow==0) return false; break;
                    case "opening": case "white": if(palette!=12 || flow!=0 || look!=0) return false; break;
                    case "early": case "stop": case "hold": if(palette!=0 || flow!=0 || look!=0) return false; break;
                    default: return false;
                }
                if(!Relay.Accept(ip,p[2],seq,t)) return false;
                RelayDJ=p[1]; RelayMode=p[4]; RelayPalette=palette; RelayFlow=flow;
                return true;
            }
            int n=Integer(p[2],1,int.MaxValue);
            if(path=="/fnm/ma" && ip==cfg.MA && p.Length==7 && p[0]=="v1"){
                int palette=Integer(p[4],0,28), flow=Integer(p[5],0,16), look=Integer(p[6],0,35);
                if(!Regex.IsMatch(p[3],@"\A(opening|club|early|white|stop|hold)\z") || !MA.Accept(ip,p[1],n,t)) return false;
                MAHold=p[3]=="hold";
                if(!MAHold){
                    LastKnown=t; Mode=p[3]; Palette=palette; Flow=flow; Look=look;
                }
                return true;
            }
            if(path!="/fnm/dj" || !cfg.DJs.Contains(ip) || p.Length!=12 || p[0]!="v2") return false;
            int next=Integer(p[3],0,int.MaxValue);
            double bpm;
            if(!double.TryParse(p[4],NumberStyles.AllowDecimalPoint,CultureInfo.InvariantCulture,out bpm)
              || !(bpm==0 || (bpm>=30 && bpm<=225))) return false;
            int fx=Integer(p[5],0,1), depth=Integer(p[6],0,127), effect=Integer(p[7],-1,127);
            int low=Integer(p[8],-1,127), cross=Integer(p[9],-1,127), mid=Integer(p[10],-1,127), high=Integer(p[11],-1,127);
            if(DJ.Session==p[1] && next<Track || !DJ.Accept(ip,p[1],n,t)) return false;
            // A new session or a gap can arrive between two Director ticks.
            // Retain the baseline flag even if another heartbeat follows immediately.
            if (DJ.First) { ChangedTrack=false; DJBaseline=true; RelayDJ=""; }
            else if (next>Track) ChangedTrack=true;
            Track=next; BPM=bpm; FX=fx; Depth=depth; Effect=effect;
            EQ[0]=low; EQ[1]=mid; EQ[2]=high; Cross=cross;
            return true;
        }
    }
}
