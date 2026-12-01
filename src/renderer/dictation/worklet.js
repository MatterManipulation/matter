// On the audio thread: each block of the microphone's samples goes to the
// page as it comes, so a busy page never makes the recording drop any. Asked
// to flush, it answers on the same port, after every block it posted before.
class Collect extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = () => this.port.postMessage("flushed");
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) this.port.postMessage(channel.slice(0));
    return true;
  }
}
registerProcessor("matter-dictation", Collect);
