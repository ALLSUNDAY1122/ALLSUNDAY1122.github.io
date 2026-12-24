Pod::Spec.new do |spec|
  spec.name = 'MotionCamera'
  spec.version = '0.1.0'
  spec.summary = 'On-device motion detection camera (frame differencing + pre-roll clip recording)'
  spec.description = 'Local Expo module: AVFoundation capture, frame-difference motion detection, VTCompressionSession ring buffer, AVAssetWriter clip saving. No network, no analytics.'
  spec.author = 'ALLSUNDAY1122'
  spec.homepage = 'https://allsunday1122.github.io/legal/support.html'
  spec.license = { :type => 'MIT' }
  spec.platforms = { :ios => '16.4' }
  spec.swift_version = '5.9'
  spec.source = { :git => 'https://github.com/ALLSUNDAY1122/ALLSUNDAY1122.github.io.git' }
  spec.static_framework = true

  spec.dependency 'ExpoModulesCore'
  spec.frameworks = 'AVFoundation', 'VideoToolbox', 'CoreMedia', 'CoreVideo', 'UIKit'

  spec.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  spec.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
