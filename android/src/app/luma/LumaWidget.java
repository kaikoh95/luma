package app.luma;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

public final class LumaWidget extends AppWidgetProvider {
    static final String COMPOSE = "app.luma.COMPOSE";

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        Intent open = new Intent(context, MainActivity.class).setAction(COMPOSE);
        PendingIntent click = PendingIntent.getActivity(context, 1, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget);
        views.setOnClickPendingIntent(R.id.widget, click);
        manager.updateAppWidget(widgetIds, views);
    }
}
