# Phase 4 mobile pilot

Version 0.5.0 adds a shared Expo/React Native customer app for Android and iOS. The domain serves public catalog browsing. The mobile app connects to the private loopback sandbox. Payments, appointments and support data are synthetic. Staff still use their existing web workspaces.

## Customer journeys

| Area | Test in the app |
|---|---|
| Account | In demo mode, sign in as Asha or Dev with the private access code. In named mode, use a provisioned customer login and passphrase with mobile version 0.7.0 or later. Close and reopen to check session recovery. Save the on-device preference for future alerts and sign out. |
| Shop and cart | Choose a city, browse a listing, update quantity, review the quoted price and hold stock. View the order in Activity. |
| Appointments | Browse services, hold an eligible time and view its status. After the operator simulates payment, reschedule an eligible visit, review extras, or request support or a replacement visit. |
| Aftercare | Request a return on a delivered line before settlement, track shipment or appointment milestones, and open a scoped support case. Existing legacy transactions appear in Activity. |
| Connection loss | After a write times out, use **Retry saved action**. The app reuses the original request identity. An unconfirmed write survives app restart and remains tied to the original demo customer. |
| Return from payment | After the operator simulates payment, open the customer's sandbox order or booking and choose **Open in sandbox app**. The app opens the detail and refreshes status from the server. The link itself cannot mark anything paid or open a different customer's record. |

This follows the same separation used in Shopify's [mobile checkout reference](https://shopify.dev/docs/storefronts/mobile/checkout-kit), where the app drives the customer journey and checkout state is managed by the commerce backend. Get It All uses its own interface and operator simulator for this phase.

## Server update

Run on Ubuntu:

```bash
cd ~/getitall &&
bash ./getitall update &&
systemctl is-active getitall.service &&
curl --noproxy '*' -fsS http://127.0.0.1:18981/health &&
printf '\n'
```

Expect `active` and version `0.5.0`. The public Caddy allowlist continues to serve catalog pages. Keep the mobile API on the SSH tunnel and use the existing private sandbox access code. The mobile API uses an independent bearer-session namespace and the same grant checks and CSRF validation as web mutations. If you roll back to an earlier server, the existing web pilot continues and the mobile app displays an update-required message.

## Build and run Android from Windows or macOS

Use Node 24, Android Studio with the required Android SDK, the toolchain for [Expo SDK 56](https://docs.expo.dev/versions/v56.0.0/), and an emulator or USB debugging device. Clone or update the repository on the workstation. In one terminal, open the tunnel using your normal SSH host:

```text
ssh -N -L 18981:127.0.0.1:18981 coreeye@core-node
```

In another terminal, start the Android emulator or connect the device, then run:

```text
adb devices
adb reverse tcp:18981 tcp:18981
cd getitall/mobile
npm ci --ignore-scripts
npm run android
```

With multiple devices pass `-s SERIAL` to adb and select the same target in Expo. On reconnect, reapply adb reverse. The development test build uses the release variant to test the embedded JavaScript bundle without Metro. The app allows cleartext Android connections only to device loopback, which adb forwards into the SSH tunnel. The install command builds locally and does not submit anything to Google Play. See [ADB](https://developer.android.com/tools/adb) and [Expo local build options](https://docs.expo.dev/more/expo-cli/).

## Build and run iOS on a Mac

Install Xcode with an iOS Simulator and the supported CocoaPods toolchain. Open the SSH tunnel **on the Mac**, then run:

```bash
cd getitall/mobile
npm ci --ignore-scripts
npm run ios
```

This is a local simulator test build. The iOS app allows an ATS exception for the loopback tunnel address. A physical iPhone needs a separately authorized signed build and a private connection design that reaches its sandbox backend. See [iOS Simulator](https://docs.expo.dev/workflow/ios-simulator/) and [Apple local networking](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking).

## QA handoff

Run `node --test` from the repository root. Then run `npm ci --ignore-scripts` and `npm run bundle` from `mobile` to verify the Android and iOS JavaScript exports. The repository includes a fixed native generation template compatible with the app's pinned Expo SDK. Android native sources are generated from tracked configuration. Verify sign-in, tap targets and text scaling, screen reader navigation on both devices, app foreground refresh, a dropped reply, and return links from cold and warm start. Confirm invalid and cross-account links fail.

Secure credentials and unresolved commands are stored with [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/). An offline sign-out clears the local credential. The server token expires separately if it could not be reached to revoke it. The alerts setting records opt-in on the device. Live identity and payment providers, push delivery, compiled signed binaries, device acceptance, and store submission have separate release gates.
