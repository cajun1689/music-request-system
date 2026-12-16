# DJ Bridge visuals receiver

The DJ Bridge updater installs the Mac controls. The receiver runs separately on a Windows PC with the .NET Framework compiler. Use a trusted booth network. Keep the existing audio feed, timing, and video composition while commissioning.

1. Copy this folder to a writable location. Run **01-Demo.cmd**. It should report PASS without opening a socket.
2. Edit **Gaslight.ini**. Set Bind to the PC’s wired IPv4, MA to the grandMA3 station and DJ to the allowed DJ Macs, separated by commas. Replace the example address. Keep all layer numbers at zero for monitoring. Limit inbound UDP 9160 to the approved sources and wired interface.
3. Run **02-Monitor.cmd**. On the Mac, open Club visuals. With Music connectors off, use Check EQ to test channel 2 and 3 controls. Connect the A9 over USB with MIDI enabled. Center the knobs after testing.
4. Save the wired PC address on each Mac. With the existing booth MA integration commissioned and the current DJ in control, choose Send visuals data. Check for an increasing DJ Bridge counter on the PC. This Mac shows the IP to allow on the receiver. Test incoming track and on-air EQ data with the output disabled.
5. The show status feed requires a separate, venue-specific MA sender. Local EQ output stays idle without a fresh club state. This package does not modify the show or install a console plugin. Use Q to quit.

Only test **03-Run-Live.cmd** after configuring a dedicated layer in a backup composition and confirming the output screens are isolated. The Arena layer Dashboard uses links 1–3 for low, mid and high cuts and 4–6 for boosts in the same order. Map each to a separate effect, starting dry. Links 7 and 8 are optional FX and energy controls. B toggles bypass. Q exits. Keep Playlist=Audio to preserve the local timer. No WING connection is required.
