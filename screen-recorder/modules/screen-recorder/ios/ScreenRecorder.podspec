Pod::Spec.new do |s|
  s.name           = 'ScreenRecorder'
  s.version        = '0.1.0'
  s.summary        = 'Broadcast picker, recording list, playback and photo save'
  s.homepage       = 'https://allsunday1122.github.io/'
  s.license        = { :type => 'MIT' }
  s.author         = 'ALLSUNDAY1122'
  s.source         = { :git => 'https://github.com/ALLSUNDAY1122/ALLSUNDAY1122.github.io.git' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source_files   = '**/*.swift'
  s.frameworks     = 'ReplayKit', 'AVFoundation', 'AVKit', 'Photos'
  s.dependency 'ExpoModulesCore'
end
