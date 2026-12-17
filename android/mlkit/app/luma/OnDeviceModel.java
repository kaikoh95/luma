package app.luma;

import com.google.mlkit.genai.common.FeatureStatus;
import com.google.mlkit.genai.common.DownloadCallback;
import com.google.mlkit.genai.prompt.GenerateContentRequest;
import com.google.mlkit.genai.prompt.GenerateContentResponse;
import com.google.mlkit.genai.prompt.Generation;
import com.google.mlkit.genai.prompt.GenerativeModel;
import com.google.mlkit.genai.prompt.TextPart;
import com.google.mlkit.genai.prompt.UsageMetadata;
import com.google.mlkit.genai.prompt.java.GenerativeModelFutures;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/** All calls run off the UI thread. Only the explicit setup button may request a system download. */
final class OnDeviceModel {
    private static <T> T await(Future<T> value, int seconds) throws Exception {
        try { return value.get(seconds, TimeUnit.SECONDS); }
        finally { if (!value.isDone()) value.cancel(true); }
    }

    private static boolean ready(GenerativeModelFutures model) throws Exception {
        return await(model.checkStatus(), 3) == FeatureStatus.AVAILABLE;
    }

    static PhoneAI.State check(boolean download) {
        try {
            GenerativeModel client = Generation.INSTANCE.getClient();
            try {
                GenerativeModelFutures model = GenerativeModelFutures.from(client);
                int status = await(model.checkStatus(), 3);
                if (download && status == FeatureStatus.DOWNLOADABLE) {
                    await(model.download(new DownloadCallback() { }), 300);
                    status = await(model.checkStatus(), 3);
                }
                switch (status) {
                    case FeatureStatus.AVAILABLE: return PhoneAI.State.AVAILABLE;
                    case FeatureStatus.DOWNLOADING: return PhoneAI.State.DOWNLOADING;
                    case FeatureStatus.DOWNLOADABLE: return PhoneAI.State.DOWNLOADABLE;
                    default: return PhoneAI.State.UNAVAILABLE;
                }
            }
            finally { client.close(); }
        } catch (Exception | LinkageError unavailable) {
            return PhoneAI.State.UNAVAILABLE;
        }
    }

    static PhoneAI generate(String prompt) throws Exception {
        GenerativeModel client = Generation.INSTANCE.getClient();
        try {
            GenerativeModelFutures model = GenerativeModelFutures.from(client);
            if (!ready(model)) throw new IllegalStateException();
            GenerateContentRequest.Builder request = new GenerateContentRequest.Builder(new TextPart(prompt));
            request.setMaxOutputTokens(512);
            GenerateContentResponse reply = await(model.generateContent(request.build()), 45);
            if (reply.getCandidates().isEmpty()) throw new IllegalStateException();
            UsageMetadata usage = reply.getUsageMetadata();
            return new PhoneAI(reply.getCandidates().get(0).getText(),
                    usage == null ? -1 : usage.getPromptTokenCount(),
                    usage == null ? -1 : usage.getCandidatesTokenCount());
        } finally {
            client.close();
        }
    }
}
