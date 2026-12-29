require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ProfileWebView'
  s.version        = package['version']
  s.summary        = 'Profile-separated WKWebView'
  s.homepage       = 'https://example.invalid'
  s.license        = 'MIT'
  s.author         = 'allsunday1122'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: 'https://example.invalid' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.swift_version  = '5.4'
  s.source_files   = "**/*.{h,m,swift}"
end
