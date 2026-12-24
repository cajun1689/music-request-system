# DJ Bridge club lighting integration

This is the offline-tested lighting integration for Gaslight, grandMA3 2.4.2.2. Back up the venue show before installing or updating its native controller. Do not replace a working show with an unverified import.

Version 1.14.12 is distributed through the normal DJ Bridge updater. Lighting remains off by default. Updating the app does not install the booth plugin, change the working legacy helpers or start the venue lights.

The bundled **DJ Bridge - Club Lighting Quick Guide.pdf** is the updated one-page visual reference for Start Club Night, Stop Show, White Only, and the wing brightness bank.

## Two operators at Gaslight

Use DJ Bridge 1.14.12 or newer on both Macs and the matching booth controller. Pair once per session.

1. On the music DJ’s Mac, connect to the DJ network and turn on **Music connectors**. Once connected, press **Share Lights**.
2. On the second Mac, connect to the booth network or club Wi-Fi. Leave **Music connectors** off. Enter the eight digits under **Club Lighting** and press **Join Lights** within 90 seconds. Use the code only once.
3. Look for **Shared lights** on the second Mac and **Two operators connected** on the first. Both people can start and stop the show, choose White Only, Early Clean or Disco Ball, run Build Up and resume. Changes can take a few seconds to appear on the other screen.
4. Use **Leave Lights** on the second Mac or **End Sharing** on the first. The music DJ keeps control and the current look stays up. When the music DJ disconnects, sharing ends.

Only the music DJ sends tempo, track changes and visuals or can trigger Fog Burst. The second Mac receives the current tempo from the XT. If the button is dim, check the music feed and wait until the opening finishes. If the code expires, end sharing and create a new one.

## Build Up on the Gaslight booth

After the Club Night opening, check that Bridge shows a live A9 or CDJ tempo. Tap **Build Up** on beat one. Your tap sets the start of the phrase. The bank follows tempo changes and cycles through three patterns on successive uses.

| Pattern | What to watch for |
| --- | --- |
| Runway | A ripple travels from stage to dance floor to garage. |
| Mirror | The two sets of lights take turns leading the pulse. |
| Cascade | The PARs answer the movers, then the chase reverses. |

Each build lasts 32 beats (16 seconds at 120 BPM). The pulses go from every four beats to every two, then every beat, and come together over the last eight beats. The peak keeps pulsing until you press **Start Club Night · Resume**. You can also press it early. The white opening does not replay.

The current movement, dimmer cues and colors stay in place. The bank dips the brightness of the stage, dance and garage movers, the upstage, downstage, side and bar PARs, and both dedicated side strobes. The sides get a gentler fade without any change in flash rate. Dark groups stay dark. Haze stays unchanged. Resume checks the group levels twice after the last pulse and corrects delayed writes. Track color changes are skipped during the build. If the five-minute rotation was on, it restarts from the same cue on return. A manual group adjustment takes priority and ends the build. Losing Bridge control also releases the effect. **Stop Show**, **White Only** and **Early Clean** replace the build.

### Install the bank between shows

1. Back up the Club show. This upgrade expects the Gaslight XT with the existing Disco Ball or 1.14.11 Build Up controller. Use **Stop Show** and verify that the grand master is at zero.
2. Import `Install DJ Bridge Build Up.xml` from the MA plugins folder into an **unused** plugin slot. Run that installer once. It checks the fixture groups and controllers, exports backups of plugins 905 and 930, then updates only 930. It preserves the booth's 5% haze setting.
3. Look for **Build Up ready** in the command history before saving the club show. If a check fails, read the message and keep the previous show. Do not run the earlier Disco Ball installer over this version.
4. At soundcheck, use the updated DJ Bridge, start Club Night, wait for the opening to finish, and press **Build Up** with music playing. Verify one early return and one full build. Confirm that **Resume** brings back the same color and movement, then check **Stop Show**.

## Disco Ball on the Gaslight booth

With **Music connectors** enabled and Club Night moving, press **Disco Ball**. The 12 movers fade into the saved Band position over one second. The hold controls only pan and tilt. Press **Start Club Night · Resume** to fade back to the previous movement over two seconds and resume rotation if it was running. A regular Start still runs the white opening. Wait for the opening to finish before using Disco Ball.

### One-time upgrade for the existing Gaslight show

1. Back up the Club show. Schedule this upgrade between shows. Stop playback, set the grand master to zero and check that the programmer and selection are empty. For a first install, keep Sequence 696 free. If the verified Disco Ball cue and matching controller are already installed, leave them in place. The installer can shorten the old two-second entry without changing the return.
2. In Finder, use **Show Package Contents** on DJ Bridge. Copy `Contents/Resources/lighting/Install DJ Bridge Disco Ball.xml` to the grandMA3 plugins directory on the booth XT. Import it into an unused plugin slot and run it once. Leave Plugins 905, 930 and 931 in their existing slots.
3. The installer checks the booth, patch, movement settings and exact existing controllers. It exports backups, stores only the 24 pan/tilt values in Sequence 696 and updates Plugin 930 with the booth's 5% haze setting. The Band show is untouched. The generic installation below is for a new setup.
4. Wait for **Disco Ball ready** and confirmation of all 24 axes. If a check fails, review the printed reason and the backup before retrying. The installer leaves the show stopped and does not save it. Review the change, save the Club show and make a new backup.
5. At soundcheck, verify discovery, a normal opening, Disco Ball, the return to the previous movement and Stop Show. Until the updated booth responds, the Mac keeps Disco Ball unavailable.

## Everyday use, after booth setup

1. Open DJ Bridge and enable **Music connectors**. This does not raise the lights.
2. **Find MA** discovers the compatible booth show. **Open MA Remote** opens its control screen. The optional address field is a fallback when broadcast discovery is unavailable.
3. Load or start the first song, then press **Start Club Night**. The opening lasts 30 seconds and lights only the movers: white, slow phased dimmer pulses and wide slow movement. PARs, bar lights and side strobes remain off. The calibrated IMRELAX forward limits remain in effect.
4. After 30 seconds, the remaining light groups come up to their saved levels and normal automatic colors and five-minute movement/dimmer rotation begin. Song changes during the opening do not interrupt it. The white opening is not in that rotation. Native CDJ changes require two seconds of playback through the mapped open A9 channel; Serato follows confirmed played-history records and may report later. **End Opening Now** skips the remainder of the opening.
5. **Stop Show** brings all lights down and stops automation. **White Only** restores the saved group levels in steady white with movement and dimmer effects off. Both can be used while music connectors are off without starting the music receivers. They are also available directly on the booth CLUB HOME and AUTO CONTROLS screens after running `Install Show Controls.lua`.
6. Dedicated lighting operators can still use the MA and optional APC. Manual color pads pause track-color automation as before.
7. **Lighting Off** or **Quit DJ Bridge** stops this computer's connectors and releases ownership. Closing the window keeps the menu-bar app open. The MA keeps running its current show and holds its last tempo if no music source remains.

The saved brightness is Stage 70%, Dance 80%, Garage 65%, each stage PAR group 55%, Bar 60%, side strobes 50%, Grand Master 100%. During the white opening, movement size is 100% with slow Div16 speed. Normal rotation restores Stage/Dance/Garage sizes 75/80/70 and the saved dimmer depths.

The Gaslight show with the December 18 rotation update runs the PAR and COB dimmers on the console. After each automatic scene settles, Plugin 905 brings Sequence 114 to 47% rhythm depth. Upstage and downstage dip in turn. The bar follows an eight-beat wave, and the four side COBs alternate four-beat and eight-beat dips. Even-numbered scenes have stronger accents. These waves lower the output under the existing brightness limits.

Changing a group master or the PAR depth by hand releases the extra waves. The operator's setting takes priority. The next automatic scene can restart them when the four group masters are back at 100% and the depth is at 30% or 47%. Stop Show, White Only, Early Clean and Disco Ball also release the waves. The Disco Ball installer checks that the rotation is compatible and leaves Plugin 905 in place.

The side-strobe beat layer runs relative to its 50% brightness master: approximately 25–50% overall output. This preserves the last captured brightness. It does not raise the strobe master to the earlier 100% setting.

## Booth setup

- Export a fresh show backup on the XT. Confirm `Gaslight_Club_Live`, booth `CWXT-E9A9VF8LTU`, and that Plugin 930 and OSC row 2 are free.
- Copy `GaslightBridge.lua` into the native folder returned by `GetPath('plugins')`. Import/run `Install Gaslight Bridge.lua` through the supported plugin workflow. Review the installer first; it guards the show/station and refuses to overwrite occupied slots.
- The existing OSC input remains UDP 8000, prefix `gma3`, Receive Command enabled. Row 2 is feedback-only UDP 9150; native SendOSC output must be enabled. Verify the exact native properties on 2.4.2.2 before saving.
- Save the show locally on the XT and export a separate verified backup.
- Test app discovery and the correct show identity before pressing Start Club Night.
- On Seth's Mac, existing standalone helpers are detected. After the booth plugin works, **Use Bridge connectors** backs up their three plist files, disables their startup, and stops only those services. Other DJs normally do not have those helpers installed.
- Verify both native CDJs, Serato/DVS, A9 USB clock and native-CDJ tempo fallback. Player 1 maps to A9 channel 2; player 2 maps to channel 3. Do not change that cabling without updating the profile/state mapping.
- Test the 30-second opening with and without music already playing. Confirm only movers light during it, a song change does not cut it short, and normal colors and full-room automation follow exactly once. Test Stop during the opening; it must cancel the pending transition.
- Test manual overrides, an unplugged APC, and Off/Quit cleanup. Test a second DJ's computer taking over, including after the old owner's app crashes.
- Copy the tested show and printable instructions to Downloads. Enable the new lighting connectors for normal club use only after these booth checks pass.

## Connection and resource behavior

Only the lease owner runs the DJ receivers, Serato reader and native helper. A paired second operator uses only the lighting controls. Other computers wait for a handoff. The shared connection uses the club XT at `10.10.1.241` with UDP feedback on port 9150. The music Mac stays on the booth LAN. A guest can use that LAN or the routed club Wi-Fi. Discovery sends a fixed request on the local private network. The MA validates the club show, booth hostname and fixed command verbs. Each computer uses request nonces. Ownership lasts 12 seconds and is renewed every four seconds. The console can keep running its rotation and dimmer waves after Bridge closes.

The bundled receiver is universal Intel/Apple Silicon and uses system CoreMIDI/libpcap; Python is not required. UDP 50001 can conflict with AnyDesk. The receiver uses passive packet capture when direct listening is unavailable. Capture permission on a new Mac must be tested; the UI reports capture errors. No DJ transport or audio-routing commands are sent.

## Recovery

Quit Bridge before re-enabling any legacy helpers. Their original plists are backed up under the app's user-data folder in `lighting-legacy-backup`, with recovery commands in `RECOVERY.txt`. Never run the old and new senders together. Disabling Bridge does not silently re-enable old background services.

The preview is not a firmware update or a replacement fixture patch. It requires the existing club cue library and plugins 901, 902, 903, 905 and 920. Tempo sync is not guaranteed downbeat/phrase alignment; the MA's Downbeat Resync remains available.

## Offline verification

Run each architecture's execution checks on its native build host. Intel tests run on `macos-15-intel`; Apple Silicon tests run on `macos-latest`. Do not force the Intel app slice with Rosetta on a user's Mac: that can trigger macOS's future-compatibility warning even when the app and its components support Apple Silicon. The release workflow scans every bundled Mach-O file for an arm64 slice before publication. This verifies the Apple Silicon requirement; full macOS 28 behavior still requires testing when that OS is available.

`npm test` builds the app and universal receiver, then runs the regression suite covering packet handling, real local UDP ownership/handoff, shutdown cleanup, the 30-second opening and stop cancellation, the guarded installer, and the actual MA Lua code in a simulated engine. `scripts/test-lighting-sqlite.js` runs separately under Electron with its rebuilt native database module; it checks read-only synthetic Serato history, loaded-track suppression, exact played-track identity and cleanup. The pull-request and release workflows run both checks. These do not verify native MA object properties, physical fixtures or another Mac's capture permissions.

## macOS network access

Allow DJ Bridge to find devices on the local network when macOS asks. Version 1.14.1 assigns stable app-specific executable UUIDs before signing, avoiding the stock Electron identity collision described in Apple TN3179. If MA is reachable in a browser but Bridge reports an unreachable host, check System Settings → Privacy & Security → Local Network for DJ Bridge. Do not disable the Mac firewall or unrelated privacy protections.

Version 1.14.2 selects the physical lighting adapter by the MA reply subnet. The Gaslight native profile accepts reply addresses only on 10.10.1.0/24 to prevent queued OSC replies being redirected by unrelated virtual adapters.

### Titan H4 fog burst

Import **Install DJ Bridge Fog Burst.xml** in an unused grandMA3 plugin slot and run it on the Gaslight XT after the club looks updates. Back up the show first and clear or store programmer edits. The installer checks the verified 7% club controller and reserves Sequence 699. Check **Gaslight-Fog-Install.txt** for PASS, then save the show. Importing and running the installer does not trigger fog.

In DJ Bridge, **Fog Burst · 100% for 30s** starts a console-timed full-output overlay. The grand master must be at 100%. The fog cue releases back to the current normal haze fader. Repeated presses do not extend it. Stop Show and White Only end the burst and turn normal haze off. Music connectors may be off; the button can borrow a short control lease. The booth and Bridge both need this update for the button.

### Early Clean

**Club Lighting → Early Clean** starts the same 12-mover white-and-pale-gold scene as the booth touchscreen. Bridge enables music sync and waits for the XT to confirm playback. The A9 tempo master sets the 32-beat sweep. Start Club Night, White Only, and Stop Show exit the scene.

For an XT already running the touchscreen scene, back up the current show, import **Install DJ Bridge Early Clean.xml** into a free plugin slot, and run it. Check **DJ-Bridge-Early-Clean-Install.txt** for PASS and save the production show. The installer checks the existing scene and controller before it writes. It leaves the scene idle during installation.
