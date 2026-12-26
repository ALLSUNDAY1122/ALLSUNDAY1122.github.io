const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')).expo;

test('bundle id and app group are consistent', () => {
  assert.strictEqual(app.ios.bundleIdentifier, 'jp.allsunday1122.screenrec');
  assert.deepStrictEqual(app.ios.entitlements['com.apple.security.application-groups'],
    ['group.jp.allsunday1122.screenrec']);
  const ext = app.extra.eas.build.experimental.ios.appExtensions[0];
  assert.strictEqual(ext.bundleIdentifier, 'jp.allsunday1122.screenrec.broadcast');
  assert.deepStrictEqual(ext.entitlements['com.apple.security.application-groups'],
    ['group.jp.allsunday1122.screenrec']);
});

test('extension files exist and handler uses the same app group', () => {
  for (const f of ['SampleHandler.swift', 'Info.plist', 'BroadcastExtension.entitlements']) {
    assert.ok(fs.existsSync(path.join(root, 'broadcast-extension', f)), f);
  }
  const swift = fs.readFileSync(path.join(root, 'broadcast-extension/SampleHandler.swift'), 'utf8');
  assert.ok(swift.includes('group.jp.allsunday1122.screenrec'));
  assert.ok(swift.includes('RPBroadcastSampleHandler'));
});

test('extension version/build derive from app.json, not hardcoded', () => {
  const plugin = fs.readFileSync(path.join(root, 'plugins/withBroadcastExtension.js'), 'utf8');
  assert.ok(plugin.includes('cfg.ios && cfg.ios.buildNumber'));
  assert.ok(plugin.includes('cfg.version'));
  assert.ok(!/CURRENT_PROJECT_VERSION:\s*'1'/.test(plugin));
  assert.ok(app.ios.buildNumber);
});

test('extension declares icon and package type (ASC silent invalidation guard)', () => {
  const plist = fs.readFileSync(path.join(root, 'broadcast-extension/Info.plist'), 'utf8');
  assert.ok(plist.includes('CFBundleIconName'));
  assert.ok(plist.includes('<string>XPC!</string>'));
  const plugin = fs.readFileSync(path.join(root, 'plugins/withBroadcastExtension.js'), 'utf8');
  assert.ok(plugin.includes('AppIcon60x60@2x.png'));
  assert.ok(plugin.includes('PRODUCT_MODULE_NAME'));
});
