package iq.itpc.splashproof;
import android.app.Activity;import android.os.Bundle;import android.view.*;import android.webkit.*;
public class Main extends Activity{boolean ready;
 @Override protected void onCreate(Bundle b){super.onCreate(b);final WebView w=new WebView(this);w.getSettings().setJavaScriptEnabled(true);w.getSettings().setDomStorageEnabled(true);w.setFitsSystemWindows(true);
  // يبقى شعار الإقلاع حتى ترسم الصفحة أول إطار، فلا فراغ بينهما
  w.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener(){public boolean onPreDraw(){if(ready)w.getViewTreeObserver().removeOnPreDrawListener(this);return ready;}});
  getSplashScreen().setOnExitAnimationListener(v->v.remove());
  w.setWebViewClient(new WebViewClient(){@Override public void onPageCommitVisible(WebView v,String u){ready=true;v.invalidate();}});
  setContentView(w);w.loadUrl("http://10.0.2.2:8123/");}}
