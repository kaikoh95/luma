package app.luma;

/** One named viewer and one OS consent flow. Replacing the request invalidates a late result. */
final class ScreenRequest {
    final String id, job, viewer;
    final long expiry;

    private ScreenRequest(String id, String job, String viewer, long expiry) {
        this.id = id;
        this.job = job;
        this.viewer = viewer;
        this.expiry = expiry;
    }

    static ScreenRequest parse(String id, String job, String viewer, Object expiresAt, Object state, long now) {
        if (!"requested".equals(state) || !ChatSession.valid(id) || !ChatSession.valid(job)
                || viewer == null || viewer.trim().isEmpty() || viewer.length() > 128 || viewer.matches("(?s).*\\p{C}.*")
                || !(expiresAt instanceof Long) || (Long)expiresAt <= now) return null;
        return new ScreenRequest(id, job, viewer, Math.min((Long)expiresAt, now + 180000L));
    }

    boolean same(ScreenRequest other) {
        return other != null && id.equals(other.id) && job.equals(other.job) && viewer.equals(other.viewer);
    }

    static int[] frameSize(int width, int height) {
        if (width < 1 || height < 1) throw new IllegalArgumentException();
        double scale = Math.min(1.0, Math.min(1280.0 / width, 800.0 / height));
        return new int[]{Math.max(1, (int)Math.round(width * scale)), Math.max(1, (int)Math.round(height * scale))};
    }
}
