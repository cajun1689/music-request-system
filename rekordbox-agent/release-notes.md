DJ Bridge 1.14.9 for Mac

- Club visuals can now follow a Windows receiver when its IP changes. Install the matching receiver on the PC, configure its wired MAC and allowed DJ adapters in BoothLan.ini, then save the PC's Ethernet MAC under Follow IP changes by MAC in DJ Bridge.
- Bridge checks the receiver's reply and its local network entry before saving a new IP. If it loses contact, it pauses cues and looks for the PC again. Reconnecting starts from the current track count so it won't advance the playlist for a missed mix.
- Bridge also watches for an IP change on the selected Mac adapter. If macOS hides a hardware address, you can select the interface by name.

Use this on a trusted local booth network that allows devices to communicate and receive local broadcasts. MAC checks do not authenticate a device cryptographically. Existing manual IP setups still work. Sending starts off on launch.

If an older copy reports a missing app-update.yml, install the signed DMG between sets to restore automatic update checks.
