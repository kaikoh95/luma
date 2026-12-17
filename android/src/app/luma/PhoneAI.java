package app.luma;

/** A single plain-text reply. No model output is interpreted as an action. */
final class PhoneAI {
    enum State { AVAILABLE, DOWNLOADABLE, DOWNLOADING, UNAVAILABLE, OMITTED }
    final String text;
    final int input, output;

    PhoneAI(String text, int input, int output) {
        if (text == null) throw new IllegalArgumentException();
        text = text.trim();
        if (text.isEmpty()) throw new IllegalArgumentException();
        int end = Math.min(text.length(), 4000);
        if (Character.isHighSurrogate(text.charAt(end - 1))) end--;
        this.text = text.substring(0, end);
        this.input = input;
        this.output = output;
    }

    boolean measured() {
        return input >= 0 && output >= 0 && (input > 0 || output > 0);
    }

    static boolean allowed(String account, String sender, String prompt) {
        return "owner".equals(account) && "owner".equals(sender) && prompt != null &&
                !prompt.trim().isEmpty() && prompt.length() <= 1800 && !prompt.matches("(?s).*\\p{Cc}.*") &&
                prompt.indexOf('\u2028') < 0 && prompt.indexOf('\u2029') < 0;
    }
}
