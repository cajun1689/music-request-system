# DJ Bridge visuals receiver

The DJ Bridge updater installs the Mac controls. The receiver runs separately on a Windows PC with the .NET Framework compiler. Use a trusted booth network. Keep the existing audio feed, timing, and video composition while commissioning.

1. Copy this folder to a writable location. Run **01-Demo.cmd**. It should report PASS without opening a socket.
2. Edit **Gaslight.ini**. Set Bind to the PC’s wired IPv4, MA to the grandMA3 station and DJ to the allowed DJ Macs, separated by commas. Replace the example address. Keep all layer numbers at zero for monitoring. Limit inbound UDP 9160 to the approved sources and wired interface.
3. Run **02-Monitor.cmd**. On the Mac, open Club visuals. With Music connectors off, use Check EQ to test channel 2 and 3 controls. Connect the A9 over USB with MIDI enabled. Center the knobs after testing.
4. Save the wired PC address on each Mac. With the existing booth MA integration commissioned and the current DJ in control, choose Send visuals data. Check for an increasing DJ Bridge counter on the PC. This Mac shows the IP to allow on the receiver. Test incoming track and on-air EQ data with the output disabled.
5. The show status feed requires a separate, venue-specific MA sender. Local EQ output stays idle without a fresh club state. This package does not modify the show or install a console plugin. Use Q to quit.

Only test **03-Run-Live.cmd** after configuring a dedicated layer in a backup composition and confirming the output screens are isolated. The Arena layer Dashboard uses links 1–3 for low, mid and high cuts and 4–6 for boosts in the same order. Map each to a separate effect, starting dry. Links 7 and 8 are optional FX and energy controls. B toggles bypass. Q exits. Keep Playlist=Audio to preserve the local timer. No WING connection is required.

## Change scenes on a live mix

For a timed Synesthesia playlist with an extra scene change on each mix, set `Playlist=DJTrack` and `TrackCooldown=5`. Leave all three layers at zero, both playlist names blank, and `PaletteRelay=false`. On the PC, enable Synesthesia OSC input on the configured port, choose the four-minute playlist and start playback. Check for track updates in Monitor first, quit Monitor, and run the live receiver on isolated preview screens. Cueing with the channel closed should leave the current scene alone. Bringing in a different song should advance once after about two seconds. Leave five seconds between changes. The timer keeps running independently. XT feedback is optional in this mode.

## Follow changes to the booth addresses

On a trusted, shared IPv4 subnet, add a local `BoothLan.ini` next to `Gaslight.ini` with the wired PC adapter and the DJ adapters that may send. Replace these examples with actual MACs and keep the file private.

```ini
ReceiverMAC=02:aa:bb:00:00:01
DJMAC=02:aa:bb:00:00:02,02:aa:bb:00:00:03
```

Restart the receiver. In DJ Bridge 1.14.9 or newer, choose the booth adapter under Club Lighting with Music connectors off. In Club visuals, save the receiver MAC under **Follow IP changes by MAC**. Enable Music connectors, wait for ownership and choose **Send visuals data**. Check the displayed IP and the Windows counter. Sending starts off on each launch.

The PC follows its wired IPv4 and uses the approved DJ MACs instead of the Bind and DJ addresses. Discovery uses local announcements and replies to UDP 9150 on the Mac and unicast queries and cues to UDP 9160 on the PC. MAC checks depend on local neighbor tables and do not prevent impersonation. A changed adapter MAC requires updating the list. Conflicting or stale entries can delay recovery. Keep both devices on the same subnet with local broadcast enabled. This does not alter firewall rules or the direct MA sender address.

For manual mode, stop the receiver, move BoothLan.ini out of the live folder, set Bind and DJ in Gaslight.ini, restart the receiver and clear the saved MAC in Bridge. Check the PC and DJ IPs and any firewall scope after address changes.
