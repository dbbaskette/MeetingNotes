import AVFoundation
import Foundation

// Stream decoded samples into a fixed envelope. A long recording never has
// to be loaded into Chromium, or even into the helper's memory, in full.
func waveform(_ path: String) throws -> Data {
  let file = try AVAudioFile(forReading: URL(fileURLWithPath: path), commonFormat: .pcmFormatFloat32, interleaved: false)
  guard file.length > 0, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16384)
    else { return Data("[]".utf8) }
  var bins = [Float](repeating: 0, count: 512)
  let length = file.length
  while file.framePosition < length {
    let offset = file.framePosition
    try file.read(into: buffer)
    guard let channels = buffer.floatChannelData, buffer.frameLength > 0 else { break }
    for frame in 0..<Int(buffer.frameLength) {
      let bin = min(511, Int((offset + Int64(frame)) * 512 / length))
      for channel in 0..<Int(buffer.format.channelCount) {
        bins[bin] = max(bins[bin], abs(channels[channel][frame]))
      }
    }
  }
  let ceiling = max(0.001, bins.max() ?? 1)
  return try JSONEncoder().encode(bins.map { Int(100 * sqrt($0 / ceiling)) })
}
