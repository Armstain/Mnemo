/** A recording that couldn't be written out on the phone. It's kept and tried again there, never sent out. */
export class PhoneVoiceError extends Error {
  constructor(
    message: string,
    /** The speech pack isn't here yet: nothing was tried, so no back-off. */
    readonly notReady = false,
  ) {
    super(message);
    this.name = 'PhoneVoiceError';
  }
}
