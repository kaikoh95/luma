package app.luma;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

final class Design {
    static final int PAPER = 0xfff8f8f5, WHITE = 0xffffffff, INK = 0xff222523,
            MUTED = 0xff636c69, TEAL = 0xff08796e, MINT = 0xffdff3eb,
            BORDER = 0xffe0e6e1, SOFT = 0xffeef1ed, RUST = 0xff984730;
    static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT, WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private final Activity context;
    Design(Activity context) { this.context = context; }

    int dp(int n) { return Math.round(n * context.getResources().getDisplayMetrics().density); }

    GradientDrawable shape(int color, int radius, boolean border) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        if (border) d.setStroke(dp(1), BORDER);
        return d;
    }

    void pad(View v, int horizontal, int vertical) {
        v.setPadding(dp(horizontal), dp(vertical), dp(horizontal), dp(vertical));
    }

    LinearLayout layout(boolean horizontal) {
        LinearLayout l = new LinearLayout(context);
        l.setOrientation(horizontal ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        if (horizontal) l.setGravity(Gravity.CENTER_VERTICAL);
        return l;
    }

    LinearLayout card() {
        LinearLayout l = layout(false);
        pad(l, 18, 17);
        l.setBackground(shape(WHITE, 22, true));
        return l;
    }

    TextView label(String text, int sp, int color, boolean medium) {
        TextView l = new TextView(context);
        l.setText(text);
        l.setTextColor(color);
        l.setTextSize(sp);
        l.setTypeface(Typeface.create(medium ? "sans-serif-medium" : "sans-serif", Typeface.NORMAL));
        l.setLineSpacing(dp(2), 1f);
        if (sp > 25) l.setLetterSpacing(-0.035f);
        return l;
    }

    Button button(String text, int color, int bg, View.OnClickListener click) {
        Button b = new Button(context);
        b.setAllCaps(false);
        b.setStateListAnimator(null);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setMinHeight(dp(48));
        b.setMinimumHeight(dp(48));
        b.setText(text);
        b.setTextColor(color);
        b.setTextSize(15);
        b.setLetterSpacing(0f);
        b.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        b.setSingleLine();
        b.setEllipsize(TextUtils.TruncateAt.END);
        b.setBackgroundTintList(null);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x288bada1), shape(bg, 16, false), shape(WHITE, 16, false)));
        pad(b, 16, 9);
        b.setOnClickListener(click);
        return b;
    }

    EditText field(String hint, int maxLength) {
        EditText f = new EditText(context);
        f.setHint(hint);
        f.setMaxLines(4);
        f.setTextColor(INK);
        f.setTextSize(17);
        f.setHintTextColor(MUTED);
        f.setSingleLine(false);
        f.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE |
                InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        f.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        if (maxLength > 0) f.setFilters(new InputFilter[]{new InputFilter.LengthFilter(maxLength)});
        f.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        f.setBackground(null);
        pad(f, 0, 8);
        f.setMinHeight(dp(52));
        f.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        return f;
    }

    void add(LinearLayout parent, View child, int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(MATCH, WRAP);
        p.topMargin = dp(top);
        parent.addView(child, p);
    }

    void inline(LinearLayout parent, View child, int gap, boolean fill) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(fill ? 0 : WRAP, WRAP, fill ? 1 : 0);
        p.setMarginStart(dp(gap));
        parent.addView(child, p);
    }
}
