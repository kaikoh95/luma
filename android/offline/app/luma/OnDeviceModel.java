package app.luma;

/** The standalone SDK build omits ML Kit. Never offer an action without a working model. */
final class OnDeviceModel {
    static PhoneAI.State check(boolean download) { return PhoneAI.State.OMITTED; }
    static PhoneAI generate(String prompt) { throw new IllegalStateException(); }
}
