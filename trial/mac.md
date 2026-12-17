# Join a RecursicaChat trial on a Mac

Follow the steps in order. Each step says what the screen shows after the step. The [trial's README](README.md) lists what to have ready.

## Steps

1. **Open the Send link on the Mac, then click to show the text.** The page shows the text hidden behind dots. Click the eye button beside the text.
   - The text shows five labeled items. The first item is the line under "Mac, paste into Terminal".
   - The link opens only a few times. Keep the page open until step 8.

2. **Install Tailscale from the official download page: [tailscale.com/download/mac](https://tailscale.com/download/mac).** Open the downloaded file and follow the installer. Allow each request, such as adding a VPN configuration.
   - The Tailscale icon appears in the menu bar at the top of the screen.
   - Skip step 2 when the Mac has Tailscale.

3. **Open the Tailscale app before pasting the command in step 5.** Open the Applications folder, then double-click Tailscale. The command in step 5 waits forever when the Tailscale app isn't running.
   - The Tailscale icon is in the menu bar.
   - Tailscale may show a window that asks to log in. Leave that window open, and don't log in there.

4. **Open Terminal.** Press Command and Space together, type Terminal, then press Return.
   - A Terminal window opens. The last line ends with a % sign.

5. **Copy the Mac command from the Send, and paste the Mac command into Terminal.** Triple-click the line under "Mac, paste into Terminal" to select the whole line. The line may wrap onto two rows on the page. Press Command and C to copy. Click the Terminal window, press Command and V to paste, then press Return.
   - Within a minute, Terminal shows a new line ending with a % sign, and no error.
   - The Tailscale window or menu shows Tailscale as connected.
   - When Terminal shows nothing for 2 minutes, press Control and C. Check that the Tailscale icon is in the menu bar, then paste the command again.

6. **Open the chat address from the Send in a web browser on the same Mac, such as Safari or Chrome.** Copy the line under "Chat address", paste the address into the browser's address bar, then press Return.
   - The RecursicaChat sign-in page opens.

7. **Click "I have a one-time key", then paste the one-time key from the Send.**
   - The page asks for a new password.

8. **Choose a password, and save the sign-in name and the password in a password manager.** The Send link may not open again after the Send page closes.
   - The RecursicaChat chat opens.
   - From then on, sign in with the sign-in name from the Send and the new password. Nobody else knows the password.

## When the Mac uses Tailscale for another network

Step 5 adds the trial as a second Tailscale account, named "trial". The Mac stays signed in to the first account. Tailscale connects one account at a time, so the first network is off while the trial account is on.

To switch accounts, click the Tailscale icon in the menu bar. Click the account in use, then click the other account.

## When the trial ends

The trial's account stops working at the trial's end.

1. **Switch back to the usual account.** Click the Tailscale icon in the menu bar, click the account in use, then click the usual account.
2. **Remove the trial's account.** Paste this line into Terminal, then press Return:

   ```text
   /Applications/Tailscale.app/Contents/MacOS/Tailscale switch remove trial
   ```

   - Terminal shows a new line ending with a % sign, and no error.
   - Tailscale versions before 1.90 don't have this command, and show an error. Update Tailscale, then paste the line again.

A Mac with no other Tailscale account skips both steps. Quit Tailscale from the menu bar icon, or delete the Tailscale app.
