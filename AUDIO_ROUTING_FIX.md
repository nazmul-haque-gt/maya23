# Maya Android Audio Routing Fix

This version targets the Bluetooth echo problem.

## Intended behavior

- Input: the **phone's built-in microphone**
- Output: the **connected Bluetooth earphone/headset**
- The microphone stream is **not monitored through the Web Audio destination**.
- Bluetooth SCO is not forcibly enabled by the patched native routing code.

## Why

The previous recorder path connected the microphone processing node to
`AudioContext.destination`, which can create microphone monitoring/feedback.
Forcing Bluetooth SCO can also cause Android to select the headset microphone.

## Important

This is a source-level correction. Build the APK with the repository's normal
GitHub Actions workflow and test with a Bluetooth headset connected.

If Android still selects the Bluetooth microphone on a particular device, the
next step is to inspect the exact Android AudioManager/AudioDeviceInfo routing
implementation in that device's build.
