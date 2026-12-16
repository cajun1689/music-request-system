using System;
using System.Collections.Generic;
using System.Globalization;

namespace Gaslight {
    // The director only emits application OSC. It has no console, mixer or DJ control output.
    public class Director {
        readonly Setup cfg;
        readonly Action<bool,string,object> output;
        public readonly Inputs Data;
        public bool Announce, Mic, Peak, Closing, Bypass;
        public bool Tracking {get; private set;}
        public string State="waiting";
        public int SceneChanges, Sent, Faults;
        public string LastError="";
        readonly double[] values=new double[16], lastValues=new double[16];
        readonly uint[] start=new uint[6], current=new uint[6], target=new uint[6];
        long previous=-1, lastNext=-1, fadeAt, lastRefresh=-100000, lastDrop=-100000, dipSince=-1;
        long peakSince=-1, peakUntil=-1, handoffUntil=-1, resumeAt=-1;
        string previousDJ="", previousMode="";
        bool used, autoPeak, paused, recovering, inFade;
        int color, overlay=-1;
        public string ColorState="dry";
        readonly int pickerCount;
        float mix, startMix;
        double smoothed, energy;
        public Director(Setup setup, Action<bool,string,object> send) {
            cfg=setup; output=send; Data=new Inputs(cfg);
            pickerCount=Array.FindAll(cfg.Colors,x=>x!="").Length;
            for(int i=0;i<16;i++) lastValues[i]=-10;
        }
        public double Value(int n) { return values[n-1]; }
        void Send(bool syn,string path,object val) {
            try {output(syn,path,val); Sent++;}
            catch(Exception e) {Faults++; LastError=e.Message;}
        }
        static double Clamp(double v) {return Math.Max(0,Math.Min(1,v));}
        static string Layer(int i) { return "/composition/layers/"+i+"/"; }

        // A centered EQ knob is dry. Independent positive ranges avoid a center snap
        // when a previously untouched knob, deck or DJ takes over.
        public double Band(int raw,bool boost) {
            if(raw<0) return 0;
            if(boost) return cfg.BoostCap*Clamp((raw-cfg.Center-cfg.Deadband)/(127.0-cfg.Center-cfg.Deadband));
            return Clamp((cfg.Center-cfg.Deadband-raw)/(double)(cfg.Center-cfg.Deadband));
        }
        void Link(int index,double value,double ease,bool refresh) {
            int layer=index<8?cfg.EqLayer:cfg.ExtraLayer;
            double next=values[index]+(Clamp(value)-values[index])*ease;
            if(Math.Abs(next-value)<0.001) next=Clamp(value);
            values[index]=next;
            if(layer==0) return;
            if(refresh || Math.Abs(next-lastValues[index])>=0.002 || (next==0 && lastValues[index]!=0)) {
                Send(false,Layer(layer)+"dashboard/link"+(1+index%8),(float)next);
                lastValues[index]=next;
            }
        }
        void Overlay(int index, bool refresh=false) {
            if(cfg.OverlayLayer==0 || (!refresh && overlay==index)) return;
            string path=Layer(cfg.OverlayLayer);
            if(index!=0 && index!=overlay) Send(false,path+"clips/"+index+"/connect",1);
            Send(false,path+"video/opacity",index==0?0f:1f);
            overlay=index;
        }
        static uint Interpolate(uint a,uint b,double ratio) {
            uint result=255;
            for(int shift=8;shift<=24;shift+=8) {
                double x=(a>>shift)&255, y=(b>>shift)&255;
                result|=(uint)Math.Round(x+(y-x)*ratio)<<shift;
            }
            return result;
        }
        void Palette(int id,long t,bool refresh) {
            if(id<=0) return;
            if(id!=color) {
                for(int j=0;j<3;j++){
                    target[j]=cfg.RGB[id][j]; start[j]=color==0?target[j]:current[j];
                }
                fadeAt=t; inFade=true; color=id;
            }
            if(!inFade && !refresh) return;
            double f=cfg.FadeSeconds<=0?1:Clamp((t-fadeAt)/(1000*cfg.FadeSeconds));
            for(int j=0;j<3;j++) {
                uint v=Interpolate(start[j],target[j],f);
                if(cfg.Colors[j]!="" && (current[j]!=v || refresh)) Send(false,cfg.Colors[j],v);
                current[j]=v;
            }
            inFade=f<1;
        }
        // In DJTrack, only the dedicated NDI clip's effect can receive color.
        // Keep this independent of track changes, the local timer and legacy XT mode.
        void Dry() {
            if(color!=0) Send(false,cfg.ColorMix,0f);
            color=0; mix=0; ColorState="dry";
        }
        void Tint(long t,bool validMA) {
            if(!Data.HasColor(t) || Bypass || Closing || Announce || Mic ||
                (Data.MA.Session!="" && (!validMA || Data.MAHold || Data.Mode!=Data.RelayMode))) {
                Dry(); return;
            }
            // A running 122 flow supersedes the static 121 cue underneath it.
            int flow=Data.RelayFlow, id=flow>0?28+flow:Data.RelayPalette;
            if(id==0) { Dry(); return; }
            bool changed=id!=color;
            bool refresh=changed || t-lastRefresh>=2000;
            if(changed) {
                uint[] stops=flow>0?cfg.Flows[flow]:cfg.RGB[id];
                ColorState=flow>0?"Flow "+flow+"  "+cfg.FlowNames[flow]:"Palette "+id+"  "+cfg.Names[id];
                for(int j=0;j<pickerCount;j++) {
                    // Sample long flows evenly on effects with fewer pickers.
                    int index=flow>0 && stops.Length>pickerCount?j*stops.Length/pickerCount:j%stops.Length;
                    target[j]=stops[index];
                    start[j]=color==0?target[j]:current[j];
                }
                startMix=mix; fadeAt=t; color=id;
            }
            if(refresh) lastRefresh=t;
            double f=cfg.FadeSeconds<=0?1:Clamp((t-fadeAt)/(1000*cfg.FadeSeconds));
            for(int j=0;j<pickerCount;j++) {
                uint v=Interpolate(start[j],target[j],f);
                if(refresh || current[j]!=v) Send(false,cfg.Colors[j],v);
                current[j]=v;
            }
            float next=(float)(startMix+(cfg.ColorStrength-startMix)*f);
            if(refresh || next!=mix) Send(false,cfg.ColorMix,next);
            mix=next;
        }
        void Music(long t,double dt,bool enabled) {
            // Require a sustained quiet passage followed by a returning bass transient.
            // This estimates a musical accent, never a guaranteed beat position.
            if(!enabled || t-Data.LevelAt>450) {
                energy=smoothed=0; lastDrop=-100000; dipSince=peakSince=peakUntil=-1; autoPeak=false; return;
            }
            smoothed+=(Data.Level-smoothed)*(1-Math.Exp(-dt/360.0));
            if(smoothed<.23 && Data.Level<.25) { if(dipSince<0) dipSince=t; }
            if(dipSince>=0 && t-dipSince>=850 && t-lastDrop>6000 && Data.Level>.55 &&
                t-Data.BassAt<220 && Data.Bass>.42 && t-Data.HitAt<180 && Data.Hit>.5) {
                lastDrop=t; dipSince=-1;
            }
            if(smoothed>.35) dipSince=-1;
            energy=Clamp(smoothed*.68+Clamp(1-(t-lastDrop)/700.0)*.44);
            if(smoothed>.62) {
                if(peakSince<0) peakSince=t;
                if(t-peakSince>=9000) peakUntil=t+12000;
            } else peakSince=-1;
            autoPeak=cfg.AutoPeak && t<peakUntil;
        }
        bool ReadyForNext(long t) { return lastNext<0 || t-lastNext>=cfg.TrackCooldown*1000L; }
        void PauseTimer(long t) {
            Send(true,"/playlist/play",0);
            paused=true; recovering=false; resumeAt=t+600;
        }
        void Playlist(bool take, bool next,long t) {
            if(!cfg.Track) return;
            if(take!=Tracking) {
                Tracking=take; resumeAt=-1;
                if(take) {
                    if(cfg.TrackList!="") Send(true,"/playlist/select",cfg.TrackList);
                    PauseTimer(t);
                    // A positive startup snapshot is only a baseline. A genuine 0 -> 1
                    // in club mode should advance immediately, even on entry.
                    if(!next) lastNext=t;
                } else if(paused) {
                    if(cfg.BackupList!="") Send(true,"/playlist/select",cfg.BackupList);
                    Send(true,"/playlist/play",1);
                    paused=false; recovering=true; resumeAt=t+600;
                }
            }
            if(take && next && ReadyForNext(t)) {
                Send(true,"/playlist/next",null); SceneChanges++; lastNext=t;
            }
            // Retransmit only idempotent play, never a lost or suppressed Next event.
            if(take && resumeAt>=0 && t>=resumeAt) { Send(true,"/playlist/play",0); resumeAt=-1; }
            if(!take && recovering && t>=resumeAt) { Send(true,"/playlist/play",1); recovering=false; }
        }
        void DJPlaylist(long t,bool dj,bool validMA,bool changed,bool baseline) {
            // No XT status plugin is required. Once seen, its stops, ambiguous
            // states and signal loss stay authoritative until a fresh club report.
            bool blocked=Data.MA.Session!="" && (!validMA || Data.MAHold || Data.Mode!="club");
            bool ready=dj && !blocked && !Bypass && !Closing && !Announce && !Mic;
            bool next=ready && changed && ReadyForNext(t);
            // Synesthesia owns the backup timer, including during a long song,
            // dropped packets or a receiver crash. Never pause or restart it on
            // heartbeats. Each accepted mix advances once and ensures Play is on.
            Tracking=ready && (next || (Tracking && !baseline));
            if(next) {
                Send(true,"/playlist/next",null);
                Send(true,"/playlist/play",1);
                SceneChanges++; lastNext=t;
            }
            State=Bypass?"bypass":blocked?"XT hold":Closing?"closing":Announce || Mic?"announcement":
                !dj?"waiting for DJ":Tracking?"DJ track":"waiting for mix";
        }
        void Release(long t) {
            if(cfg.DJTrack) { if(cfg.PaletteRelay) Dry(); Tracking=false; return; }
            Playlist(false,false,t);
            if(used) {
                for(int i=0;i<16;i++) Link(i,i==12?.5:0,1,true);
                // A confirmed Stop survives signal loss. The operator can explicitly release it with B.
                if(overlay!=4) Overlay(0);
                used=false; color=0; inFade=false;
            }
            previousMode=""; previousDJ=""; handoffUntil=-1;
            Music(t,0,false);
        }
        public void Stop(long t) { Bypass=true; Release(t); State="released"; }
        public void Tick(long t) {
            if(t<previous) throw new ArgumentException("Use monotonic time");
            double dt=previous<0?40:Math.Min(t-previous,250); previous=t;
            bool dj=Data.DJ.Alive(t), valid=Data.MA.Alive(t) && t-Data.LastKnown<3800;
            bool track=Data.ChangedTrack; Data.ChangedTrack=false;
            bool baseline=Data.DJBaseline; Data.DJBaseline=false;
            if(cfg.DJTrack) {
                DJPlaylist(t,dj,valid,track,baseline);
                if(cfg.PaletteRelay) Tint(t,valid);
                return;
            }
            if(Bypass || !valid) {
                State=Bypass?"bypass":overlay==4?"stop held":"waiting";
                if(Bypass && overlay==4) Overlay(0);
                Release(t); return;
            }
            bool refresh=!used || t-lastRefresh>=3000;
            if(refresh) lastRefresh=t;
            used=true;
            if(dj && previousDJ!=Data.DJ.Session) {
                if(previousDJ!="" && Data.Mode=="club") handoffUntil=t+4500;
                previousDJ=Data.DJ.Session;
            }
            bool club=Data.Mode=="club";
            bool speech=club && (Announce || Mic);
            if(!club) {handoffUntil=-1; Peak=false; Closing=false; Announce=false;}
            bool music=club && !speech && !Closing;
            Music(t,dt,music && (cfg.Energy || cfg.AutoPeak));
            bool peak=music && (Peak || autoPeak);
            State=!club?Data.Mode:speech?"announcement":Closing?"closing":t<handoffUntil?"handoff":peak?"peak":"club";
            int clip=0;
            switch(State) {
                case "opening":clip=1;break;
                case "early":clip=2;break;
                case "white":clip=3;break;
                case "stop":clip=4;break;
                case "announcement":clip=5;break;
                case "handoff":clip=6;break;
                case "closing":clip=7;break;
                case "peak":clip=8;break;
            }
            Overlay(clip,refresh);
            // No takeover on initial load, during the opener, or in the operator's quiet modes.
            Playlist(club && dj && Data.Track>0 && !Closing, music && track && previousMode=="club" && t>=handoffUntil,t);
            previousMode=Data.Mode;
            if(club || Data.Mode=="opening" || Data.Mode=="white") Palette(Data.Palette,t,refresh);
            else if(Data.Mode=="early") Palette(27,t,refresh);
            double ease=1-Math.Exp(-dt/cfg.SmoothingMs);
            bool eq=music && dj;
            for(int i=0;i<3;i++) {
                int raw=eq?Data.EQ[i]:-1;
                Link(i,Band(raw,false),ease,refresh);
                Link(i+3,Band(raw,true),ease,refresh);
            }
            double fx=eq && cfg.BeatFX && Data.FX==1?cfg.FxCap*Data.Depth/127:0;
            Link(6,fx,ease,refresh);
            Link(7,cfg.Energy && music?energy:0,ease,refresh);
            // Additional layer is optional. Map each link to a different visual parameter.
            int effect=Data.Effect;
            Link(8,effect==55 || effect==42 || effect==51?fx:0,ease,refresh);
            Link(9,effect==59 || effect==58?fx:0,ease,refresh);
            Link(10,effect==54?fx:0,ease,refresh);
            Link(11,music&&Data.Look>0?(Data.Look-1)/34.0:0,ease,refresh);
            Link(12,eq && Data.Cross>=0?Data.Cross/127.0:.5,ease,refresh);
            Link(13,music?Data.Flow/16.0:0,ease,refresh);
            Link(14,peak?.65:0,ease,refresh);
            Link(15,music && cfg.Energy?Clamp(1-(t-lastDrop)/600.0):0,ease,refresh);
        }
    }
}
