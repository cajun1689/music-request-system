// User-session launcher for the Gaslight visuals PC. Build once with the
// installed framework. Never install or run this with administrative rights.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Threading;

namespace Gaslight {
    public static class BoothStart {
        const string Playlist="gaslight 4m";
        const string LinkName="Gaslight Visuals.lnk";
        static readonly string Folder=AppDomain.CurrentDomain.BaseDirectory;
        static readonly string Exe=Path.Combine(Folder,"GaslightVisuals.exe");
        static readonly string Syn=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),"Synesthesia","Synesthesia.exe");
        static readonly string Arena=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"Resolume Arena","Arena.exe");
        static readonly int Session=Process.GetCurrentProcess().SessionId;
#if !BOOTH_UPDATE
        static bool failed;
        static void Info(string line) {
            Console.WriteLine(line);
            try {File.AppendAllText(Path.Combine(Folder,"Startup.log"),DateTime.Now.ToString("s")+"  "+line+Environment.NewLine);}
            catch(IOException) {} catch(UnauthorizedAccessException) {}
        }
        static void Fail(string msg) { failed=true; Info("Check: "+msg); }
        static bool Running(string file) {
            foreach(Process p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(file))) {
                using(p) {
                    try { if(!p.HasExited && p.SessionId==Session) return true; }
                    catch(InvalidOperationException) {}
                }
            }
            return false;
        }
        static void StartApp(string file,string args) {
            ProcessStartInfo options=new ProcessStartInfo(file,args);
            options.WorkingDirectory=Path.GetDirectoryName(file);
            options.UseShellExecute=true;
            if(file==Exe) options.WindowStyle=ProcessWindowStyle.Minimized;
            using(Process p=Process.Start(options)) {
                if(p==null) throw new InvalidOperationException("Could not start "+file);
            }
            Info("Started "+Path.GetFileName(file));
        }
        static void EnsureApp(string file) {
            try {
                if(Running(file)) { Info(Path.GetFileName(file)+" already open"); return; }
                if(!File.Exists(file)) throw new FileNotFoundException(file);
                StartApp(file,"");
            } catch(Exception e) { Fail(e.Message); }
        }
#endif
        static bool HasPort(int port,IPAddress address) {
            foreach(var ep in IPGlobalProperties.GetIPGlobalProperties().GetActiveUdpListeners())
                if(ep.Port==port && (ep.Address.Equals(IPAddress.Any) || ep.Address.Equals(address))) return true;
            return false;
        }
        static bool WiredReady(IPAddress address) {
            foreach(var nic in NetworkInterface.GetAllNetworkInterfaces()) {
                if(nic.OperationalStatus!=OperationalStatus.Up || nic.NetworkInterfaceType!=NetworkInterfaceType.Ethernet) continue;
                foreach(var unicast in nic.GetIPProperties().UnicastAddresses)
                    if(unicast.Address.Equals(address))return true;
            }
            return false;
        }
        static Setup Settings(string path,BoothLan lan) {
            Setup cfg=Setup.Load(path);
            cfg.CheckLive(lan!=null);
            if(!cfg.DJTrack || cfg.AudioPort!=0 || cfg.MicDevice!="")throw new InvalidOperationException("Use the DJTrack profile without an audio input.");
            return cfg;
        }
#if !BOOTH_UPDATE
        static void Install() {
            Settings(Folder,BoothLan.Load(Folder));
            foreach(string file in new[]{Exe,Syn,Arena}) if(!File.Exists(file)) throw new FileNotFoundException("Missing "+file);
            string startup=Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            if(!Directory.Exists(startup))throw new DirectoryNotFoundException("Startup folder unavailable");
            string path=Path.Combine(startup,LinkName);
            string target=Path.Combine(Folder,"GaslightStart.exe");
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
            dynamic link=shell.CreateShortcut(path);
            if(File.Exists(path) && !String.Equals((string)link.TargetPath,target,StringComparison.OrdinalIgnoreCase))
                throw new IOException("Different shortcut already exists at "+path);
            link.TargetPath=target;
            link.Arguments="";
            link.WorkingDirectory=Folder;
            link.Description="Start Synesthesia, Resolume Arena and the Gaslight track receiver at sign-in";
            link.WindowStyle=7;
            link.Save();
            dynamic check=shell.CreateShortcut(path);
            if(!File.Exists(path) || !String.Equals((string)check.TargetPath,target,StringComparison.OrdinalIgnoreCase))
                throw new IOException("Shortcut verification failed");
            Info("Verified current-user shortcut "+path);
            Info("Target "+target);
        }
        static void Play(int port) {
            using(var s=new UdpClient(new IPEndPoint(IPAddress.Loopback,0))) {
                s.Connect(IPAddress.Loopback,port);
                byte[] select=Osc.Encode("/playlist/select",Playlist);
                s.Send(select,select.Length);
                Thread.Sleep(750);
                byte[] play=Osc.Encode("/playlist/play",1);
                s.Send(play,play.Length);
                Info("Requested "+Playlist+" and Play on local OSC "+port);
            }
        }
#else
        // Compiled into the temporary updater only. No path or file names are
        // taken from a network message, an INI file or a command-line argument.
        static readonly string Target=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            "Documents","fnm-rehearsal","Gaslight_4m");
        static readonly string[] Payload={
            "BoothLan.cs","BoothStart.cs","Show.cs","Setup.cs","Director.cs","Inputs.cs","Osc.cs","Mic.cs",
            "Build.cmd","05-Enable-Startup.cmd","BoothLan.ini","GaslightStart.exe","GaslightVisuals.exe"
        };
        static bool Same(string a,string b) {
            return String.Equals(Path.GetFullPath(a).TrimEnd(Path.DirectorySeparatorChar),
                Path.GetFullPath(b).TrimEnd(Path.DirectorySeparatorChar),StringComparison.OrdinalIgnoreCase);
        }
        static bool Active(string name) {
            foreach(Process p in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(name))) {
                using(p) {
                    try {
                        if(!p.HasExited && Same(p.MainModule.FileName,Path.Combine(Target,name))) return true;
                    } catch(InvalidOperationException) { if(!p.HasExited) throw; }
                }
            }
            return false;
        }
        static void CheckIdle(string bind) {
            if(Active("GaslightVisuals.exe"))
                throw new IOException("Press Q in the old Gaslight receiver, then run the update again. Leave Arena and Synesthesia open.");
            if(Active("GaslightStart.exe"))throw new IOException("Wait for the startup launcher to finish.");
            if(bind!=null && HasPort(9160,IPAddress.Parse(bind)))
                throw new IOException("UDP 9160 is occupied. Check the existing receiver and Monitor.");
        }
        static void LaunchReceiver() {
            string exe=Path.Combine(Target,"GaslightVisuals.exe");
            var start=new ProcessStartInfo(exe,"live") {WorkingDirectory=Target,UseShellExecute=true};
            using(Process p=Process.Start(start)) {
                if(p==null || p.WaitForExit(2200))throw new IOException("Receiver exited. Check the settings before restarting.");
            }
        }
        static void Restore(string backup) {
            if(!File.Exists(Path.Combine(backup,"GaslightVisuals.exe")) ||
               !File.Exists(Path.Combine(backup,"GaslightStart.exe")))
                throw new IOException("Backup is incomplete.");
            string saved=Path.Combine(backup,"Replaced-"+Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(saved);
            foreach(string name in Payload) {
                string current=Path.Combine(Target,name), previous=Path.Combine(backup,name);
                if(name=="BoothLan.ini" && File.Exists(previous)) continue; // Pre-existing settings were never replaced.
                if(File.Exists(current)) File.Move(current,Path.Combine(saved,name));
                if(File.Exists(previous)) File.Copy(previous,current);
            }
            Console.WriteLine("Previous receiver restored. Other apps and the sign-in shortcut were left alone.");
        }
        static int Update(string[] args) {
            if(args.Length!=1 || (args[0]!="apply" && args[0]!="check" && args[0]!="restore"))
                throw new ArgumentException("Run Update-Booth.cmd from the extracted update folder.");
            if(!Directory.Exists(Target))throw new DirectoryNotFoundException("Missing booth folder "+Target);
            using(var gate=new Mutex(false,@"Local\GaslightVisualStart")) {
                try { if(!gate.WaitOne(0))throw new IOException("Wait for the startup launcher or other update to finish."); }
                catch(AbandonedMutexException) {}
                if(args[0]=="restore") {
                    if(!Same(new DirectoryInfo(Folder).Parent.FullName,Path.Combine(Target,"BoothBackups")))
                        throw new IOException("Run Restore.cmd from the original backup folder.");
                    CheckIdle(null);
                    Restore(Folder);
                    LaunchReceiver();
                    return 0;
                }
                string source=Environment.CurrentDirectory;
                if(Same(source,Target))throw new IOException("Extract the update into its own folder outside the live folder.");
                foreach(string name in new[]{"GaslightVisuals.exe","GaslightStart.exe","Gaslight.ini","Palettes.txt"}) {
                    if(!File.Exists(Path.Combine(Target,name)))throw new FileNotFoundException("Missing live file "+name);
                }
                BoothLan lan=BoothLan.Load(source);
                if(lan==null)throw new IOException("Missing prepared BoothLan.ini in this update folder.");
                Setup cfg=Settings(Target,lan);
                if(!lan.Refresh())throw new IOException("Connect the selected Ethernet adapter and check ReceiverMAC before updating.");
                if(lan.Bind==cfg.MA)throw new IOException("The receiver IP conflicts with the console address.");
                foreach(string name in Payload) {
                    string input=Path.Combine(name.EndsWith(".exe")?Folder:source,name), dest=Path.Combine(Target,name);
                    if(!File.Exists(input))throw new FileNotFoundException("Missing update file "+name);
                    if(File.Exists(dest) && (File.GetAttributes(dest)&FileAttributes.ReparsePoint)!=0)
                        throw new IOException("Cannot update a link: "+name);
                    if(name=="BoothLan.ini" && File.Exists(dest) && File.ReadAllText(input)!=File.ReadAllText(dest))
                        throw new IOException("Existing BoothLan.ini differs. Keep the live settings and check the update folder.");
                }
                Console.WriteLine("Checked "+Target+" and Ethernet "+lan.Bind);
                if(args[0]=="check") {
                    Console.WriteLine("Preflight passed. Receiver "+(Active("GaslightVisuals.exe")?"running. Press Q in the receiver before installation.":"stopped.")+" No files changed.");
                    return 0;
                }
                CheckIdle(lan.Bind);
                string backup=Path.Combine(Target,"BoothBackups",DateTime.Now.ToString("yyyyMMdd-HHmmss")+"-"+Guid.NewGuid().ToString("N").Substring(0,6));
                Directory.CreateDirectory(backup);
                foreach(string name in Payload) {
                    string path=Path.Combine(Target,name);
                    if(File.Exists(path))File.Copy(path,Path.Combine(backup,name));
                }
                File.Copy(Path.Combine(Folder,"BoothUpdate.exe"),Path.Combine(backup,"BoothUpdate.exe"));
                File.WriteAllText(Path.Combine(backup,"Restore.cmd"),
                    "@echo off\r\ncd /d \"%~dp0\" || exit /b 1\r\n\"%~dp0BoothUpdate.exe\" restore\r\npause\r\n");
                Console.WriteLine("Rollback: press Q in the new receiver, then open "+Path.Combine(backup,"Restore.cmd"));
                CheckIdle(lan.Bind);
                try {
                    foreach(string name in Payload) {
                        string dest=Path.Combine(Target,name);
                        if(name=="BoothLan.ini" && File.Exists(dest)) continue;
                        File.Copy(Path.Combine(name.EndsWith(".exe")?Folder:source,name),dest,true);
                    }
                    LaunchReceiver();
                } catch {
                    if(!Active("GaslightVisuals.exe")) Restore(backup);
                    throw;
                }
                Console.WriteLine("Receiver launched once in live mode. Confirm the incoming DJ counter. Gaslight.ini was preserved.");
                return 0;
            }
        }
#endif
        public static int Main(string[] args) {
#if BOOTH_UPDATE
            try { return Update(args); }
            catch(Exception e) { Console.Error.WriteLine("Update stopped. "+e.Message); return 1; }
#else
            try {
                if(args.Length==1 && args[0]=="install") { Install();return 0; }
                if(args.Length!=0) throw new ArgumentException("Expected install or no arguments");
                using(var gate=new Mutex(false,@"Local\GaslightVisualStart")) {
                    try { if(!gate.WaitOne(0)) return 0; } catch(AbandonedMutexException) {}
                    Info("Starting booth visuals");
                    bool already=Running(Exe);
                    EnsureApp(Syn);
                    // Let NDI register before Arena opens its saved composition.
                    if(!Running(Arena)) Thread.Sleep(8000);
                    EnsureApp(Arena);
                    BoothLan lan=BoothLan.Load(Folder);
                    Setup cfg=Settings(Folder,lan);
                    IPAddress wired=lan==null ? IPAddress.Parse(cfg.Bind) : null;
                    if(lan!=null && lan.Refresh()) wired=IPAddress.Parse(lan.Bind);
                    bool receiver=already && wired!=null && HasPort(9160,wired);
                    bool playlist=(receiver || (lan!=null && already)) && Running(Syn) && HasPort(cfg.SynPort,IPAddress.Loopback);
                    if(receiver && playlist) { Info("Receiver already listening. Playback left alone."); return 0; }
                    // Never block local playback waiting for Ethernet, a DJ or grandMA.
                    int stable=0;
                    bool blocked=false;
                    Stopwatch clock=Stopwatch.StartNew();
                    while(clock.Elapsed.TotalSeconds<180 && (!playlist || (!receiver && !blocked))) {
                        if(!playlist) {
                            stable=Running(Syn) && HasPort(cfg.SynPort,IPAddress.Loopback)?stable+1:0;
                            if(stable>=6) { Play(cfg.SynPort); playlist=true; }
                        }
                        if(!receiver && !blocked && lan!=null)
                            wired=lan.Refresh()?IPAddress.Parse(lan.Bind):null;
                        // In automatic mode the receiver itself waits for the pinned
                        // Ethernet adapter, even beyond the launcher's startup timeout.
                        if(!receiver && !blocked && (lan!=null || WiredReady(wired))) {
                            if(Running(Exe)) receiver=wired!=null && HasPort(9160,wired);
                            else if(wired!=null && HasPort(9160,wired)) { Fail("UDP 9160 is in use. Close Monitor before starting live."); blocked=true; }
                            else if(File.Exists(Exe)) {
                                StartApp(Exe,"live");
                                Thread.Sleep(1800);
                                if(!Running(Exe)) { Fail("Receiver exited. Check Gaslight.ini and Ethernet."); blocked=true; }
                            } else { Fail("Missing "+Exe); blocked=true; }
                            if(receiver) Info("Receiver listening on Ethernet "+wired+" UDP 9160");
                        }
                        if(!receiver || !playlist) Thread.Sleep(1000);
                    }
                    if(!playlist)Fail("Check Synesthesia OSC input and playlist.");
                    if(!receiver && lan!=null && wired==null && Running(Exe))
                        Info("Receiver waiting for pinned Ethernet. Timed playback remains local.");
                    else if(!receiver) Fail("Check the Ethernet address and run 03-Run-Live.cmd.");
                    if(!Running(Arena))Fail("Check Arena startup.");
                    if(!failed)Info("Startup complete");
                    return failed?1:0;
                }
            } catch(Exception e) { Fail(e.Message); return 1; }
#endif
        }
    }
}
