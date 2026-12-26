const { withXcodeProject, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const TARGET = 'BroadcastExtension';
const BUNDLE_ID = 'jp.allsunday1122.screenrec.broadcast';
const FILES = ['SampleHandler.swift', 'Info.plist', 'BroadcastExtension.entitlements'];

function withExtensionFiles(config) {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const src = path.join(cfg.modRequest.projectRoot, 'broadcast-extension');
      const dest = path.join(cfg.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(dest, { recursive: true });
      for (const f of FILES) fs.copyFileSync(path.join(src, f), path.join(dest, f));
      return cfg;
    },
  ]);
}

function withExtensionTarget(config) {
  return withXcodeProject(config, (cfg) => {
    const proj = cfg.modResults;
    if (proj.pbxTargetByName(TARGET)) return cfg;

    const target = proj.addTarget(TARGET, 'app_extension', TARGET, BUNDLE_ID);

    // Group path is TARGET, so file references must be bare filenames;
    // prefixing them with TARGET/ doubles the path (BroadcastExtension/BroadcastExtension/...).
    const group = proj.addPbxGroup(FILES, TARGET, TARGET);
    const mainGroupId = proj.getFirstProject().firstProject.mainGroup;
    proj.addToPbxGroup(group.uuid, mainGroupId);

    proj.addBuildPhase(
      ['SampleHandler.swift'],
      'PBXSourcesBuildPhase',
      'Sources',
      target.uuid
    );
    proj.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    proj.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    for (const fw of ['ReplayKit.framework', 'AVFoundation.framework', 'CoreMedia.framework']) {
      proj.addFramework(fw, { target: target.uuid });
    }

    const configs = proj.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configs)) {
      const entry = configs[key];
      if (typeof entry !== 'object' || !entry.buildSettings) continue;
      if (entry.buildSettings.PRODUCT_NAME !== `"${TARGET}"`) continue;
      Object.assign(entry.buildSettings, {
        INFOPLIST_FILE: `"${TARGET}/Info.plist"`,
        CODE_SIGN_ENTITLEMENTS: `"${TARGET}/BroadcastExtension.entitlements"`,
        SWIFT_VERSION: '5.0',
        IPHONEOS_DEPLOYMENT_TARGET: '15.1',
        TARGETED_DEVICE_FAMILY: '"1"',
        // Extension version/build must match the host app, otherwise
        // App Store Connect invalidates the binary. Derive from app.json
        // (single source) instead of hardcoding.
        MARKETING_VERSION: cfg.version || '0.1.0',
        CURRENT_PROJECT_VERSION: String((cfg.ios && cfg.ios.buildNumber) || '1'),
        GENERATE_INFOPLIST_FILE: 'NO',
        SKIP_INSTALL: 'YES',
      });
    }
    return cfg;
  });
}

module.exports = (config) => withExtensionTarget(withExtensionFiles(config));
