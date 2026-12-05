const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins')

module.exports = config => {
  config = withAndroidManifest(config, value => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(value.modResults)
    application.$['android:networkSecurityConfig'] = '@xml/getitall_loopback_network'
    return value
  })
  return withDangerousMod(config, ['android', value => {
    const xml = join(value.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml')
    mkdirSync(xml, { recursive: true })
    writeFileSync(join(xml, 'getitall_loopback_network.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        <domain>127.0.0.1</domain>
        <domain>localhost</domain>
    </domain-config>
</network-security-config>
`)
    return value
  }])
}
