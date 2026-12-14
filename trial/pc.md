# Join a RecursicaChat trial on a Windows PC

Follow the steps in order. Each step says what the screen shows after the step. The [trial's README](README.md) lists what to have ready.

## Steps

1. **Open the Send link on the PC, then click to show the text.** The page shows the text hidden behind dots. Click the eye button beside the text.
   - The text shows five labeled items. The second item is the line under "PC, paste into PowerShell".
   - The link opens only a few times. Keep the page open until step 8.

2. **Install Tailscale from the official download page: [tailscale.com/download/windows](https://tailscale.com/download/windows).** Open the downloaded file and follow the installer. Click Yes when Windows asks to allow changes.
   - The Tailscale icon appears in the system tray, at the bottom right of the screen. The icon may be under the ^ arrow.
   - Skip step 2 when the PC has Tailscale.

3. **Open the Tailscale app before pasting the command in step 5.** Click Start, type Tailscale, then press Enter.
   - The Tailscale icon is in the system tray.
   - Tailscale may show a window or a web page that asks to log in. Leave that window open, and don't log in there.

4. **Open PowerShell.** Click Start, type PowerShell, then press Enter. Use PowerShell, not Command Prompt: the PC command works only in PowerShell.
   - A PowerShell window opens. The last line starts with PS and ends with a > sign.

5. **Copy the PC command from the Send, and paste the PC command into PowerShell.** Triple-click the line under "PC, paste into PowerShell" to select the whole line. The line may wrap onto two rows on the page. Press Ctrl and C to copy. Click the PowerShell window, press Ctrl and V to paste, then press Enter.
   - Within a minute, PowerShell shows a new line starting with PS, and no red error text.
   - The Tailscale icon in the system tray shows Tailscale as connected.
   - When PowerShell shows nothing for 2 minutes, press Ctrl and C. Check that the Tailscale icon is in the system tray, then paste the command again.

6. **Open the chat address from the Send in a web browser on the same PC, such as Edge or Chrome.** Copy the line under "Chat address", paste the address into the browser's address bar, then press Enter.
   - The RecursicaChat sign-in page opens.

7. **Click "I have a one-time key", then paste the one-time key from the Send.**
   - The page asks for a new password.

8. **Choose a password, and save the sign-in name and the password in a password manager.** The Send link may not open again after the Send page closes.
   - The RecursicaChat chat opens.
   - From then on, sign in with the sign-in name from the Send and the new password. Nobody else knows the password.

## When the PC uses Tailscale for another network

Step 5 adds the trial as a second Tailscale account, named "trial". The PC stays signed in to the first account. Tailscale connects one account at a time, so the first network is off while the trial account is on.

To switch accounts, right-click the Tailscale icon in the system tray. Click the account in use, then click the other account.

## When the trial ends

The trial's account stops working at the trial's end.

1. **Switch back to the usual account.** Right-click the Tailscale icon in the system tray, click the account in use, then click the usual account.
2. **Remove the trial's account.** Paste this line into PowerShell, then press Enter:

   ```text
   & "C:\Program Files\Tailscale\tailscale.exe" switch remove trial
   ```

   - PowerShell shows a new line starting with PS, and no red error text.
   - Tailscale versions before 1.90 don't have this command, and show an error. Update Tailscale, then paste the line again.

A PC with no other Tailscale account skips both steps. Exit Tailscale from the system tray icon, or uninstall Tailscale.
