/* Bounded, verifiable reasoning. Not an artificial claim of a universal LLM.
   Arithmetic uses a lexer/parser (never eval). Linear systems verify residuals.
   Biology answers cite authored local material, not generated scientific facts. */
(function(root){
  'use strict';
  var last=[],seq=0;
  function normalize(s){
    return String(s||'').replace(/[۰-۹]/g,function(d){return String(d.charCodeAt(0)-1776);})
      .replace(/[٠-٩]/g,function(d){return String(d.charCodeAt(0)-1632);})
      .replace(/ي/g,'ی').replace(/ك/g,'ک').replace(/\u200c/g,' ')
      .replace(/[−–]/g,'-').replace(/[×]/g,'*').replace(/[÷]/g,'/').replace(/٫/g,'.').trim();
  }
  function fmt(n){return Number(n.toPrecision(10)).toString().replace(/\d/g,function(d){return '۰۱۲۳۴۵۶۷۸۹'[d];});}
  function calculate(text){
    var source=normalize(text).replace(/\*\*/g,'^').replace(/\s/g,'');
    if(source.length>512||!/^[0-9eE.+*/^()%\-]+$/.test(source))throw new Error('فقط یک عبارت عددی با عملگرهای +، -، ×، ÷، توان و پرانتز بفرست.');
    var toks=source.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[()+*/^%\-]/g)||[];
    if(toks.join('')!==source||toks.length>128)throw new Error('عبارت کامل و معتبر نیست.');
    var i=0,depth=0;
    function checked(n){if(!isFinite(n)||Math.abs(n)>1e100)throw new Error('نتیجه خارج از محدوده‌ی محاسبه یا تقسیم بر صفر است.');return n;}
    function primary(){
      if(++depth>24)throw new Error('پرانتزهای بیش از حد تو در تو هستند.');
      var t=toks[i++],v;
      if(t==='('){v=sum();if(toks[i++]!==')')throw new Error('پرانتز بسته نشده.');}
      else if(t&&/^(?:\d|\.)/.test(t))v=+t;
      else throw new Error('عدد یا پرانتز در این بخش کم است.');
      depth--;if(toks[i]==='%'){i++;v/=100;}
      return checked(v);
    }
    function power(){var v=primary();if(toks[i]==='^'){i++;v=checked(Math.pow(v,unary()));}return v;}
    function unary(){if(toks[i]==='+'){i++;return unary();}if(toks[i]==='-'){i++;return -unary();}return power();}
    function product(){var v=unary();while(toks[i]==='*'||toks[i]==='/'){var op=toks[i++],b=unary();if(op==='/'&&b===0)throw new Error('تقسیم بر صفر تعریف نشده.');v=checked(op==='*'?v*b:v/b);}return v;}
    function sum(){var v=product();while(toks[i]==='+'||toks[i]==='-'){var op=toks[i++],b=product();v=checked(op==='+'?v+b:v-b);}return v;}
    var v=sum();if(i!==toks.length)throw new Error('بین عددها عملگر کم است.');return {value:v,expression:source};
  }
  function linearSide(side){
    var s=side.replace(/\s/g,'').replace(/\*/g,'');
    if(!s||!/^[0-9.xyz+\-.]+$/.test(s))throw new Error('معادله را با ضرایب عددی و متغیرهای x، y، z بنویس.');
    var terms=s.match(/[+-]?[^+-]+/g)||[],v={x:0,y:0,z:0,c:0};
    terms.forEach(function(t){
      var m=t.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)?)?([xyz])$/);
      if(m){var c=m[1];v[m[2]]+=c===''||c==null||c==='+'?1:c==='-'?-1:+c;}
      else if(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(t))v.c+=+t;
      else throw new Error('در این ابزار، فقط معادلات خطی پشتیبانی می‌شوند.');
    });return v;
  }
  function solveLinear(raw){
    var eq=normalize(raw).match(/[+\-.\d xyz*]+=[+\-.\d xyz*]+/g)||[];
    if(eq.length<1||eq.length>3)throw new Error('یک تا سه معادله‌ی خطی کامل بفرست، مثلاً x+y=5 و x-y=1.');
    var used={};
    var rows=eq.map(function(s){var a=s.split('='),l=linearSide(a[0]),r=linearSide(a[1]);['x','y','z'].forEach(function(k){if(l[k]!==r[k])used[k]=true;});return {x:l.x-r.x,y:l.y-r.y,z:l.z-r.z,b:r.c-l.c};});
    var vars=['x','y','z'].filter(function(k){return used[k];});
    if(vars.length!==rows.length)throw new Error('برای جواب یکتا، تعداد معادلات مستقل باید با تعداد مجهول‌ها برابر باشد.');
    var n=vars.length,A=rows.map(function(r){return vars.map(function(k){return r[k];}).concat(r.b);}),original=A.map(function(r){return r.slice();});
    for(var j=0;j<n;j++){
      var pivot=j;for(var k=j+1;k<n;k++)if(Math.abs(A[k][j])>Math.abs(A[pivot][j]))pivot=k;
      if(Math.abs(A[pivot][j])<1e-10)throw new Error('این دستگاه جواب یکتای قابل‌اتکا ندارد؛ معادلات وابسته یا ناسازگارند.');
      var swap=A[j];A[j]=A[pivot];A[pivot]=swap;
      var d=A[j][j];for(var c=j;c<=n;c++)A[j][c]/=d;
      for(var i=0;i<n;i++)if(i!==j){var f=A[i][j];for(c=j;c<=n;c++)A[i][c]-=f*A[j][c];}
    }
    var sol=A.map(function(r){return r[n];});
    original.forEach(function(r){var residual=r.slice(0,n).reduce(function(a,c,i){return a+c*sol[i];},0)-r[n];if(!isFinite(residual)||Math.abs(residual)>1e-7*Math.max(1,Math.abs(r[n])))throw new Error('جواب با جایگذاری تأیید نشد.');});
    return {variables:vars,values:sol,equations:eq};
  }
  function extractExpression(q){
    return normalize(q).replace(/(?:لطفا|لطفاً|محاسبه کن|محاسبه|حساب کن|حساب|حاصل|چقدر میشه|چند میشه|میشه|چی میشه|برابر است با|جواب|است|کن|=|[؟?])/g,'').trim();
  }
  function localSources(q){
    var bank=root.CaspierData&&root.CaspierData.bank||[],n=normalize(q).toLowerCase();
    var stop=/^(چی|چیه|چرا|چطور|توضیح|بده|کن|را|رو|از|به|در|با|این|آن|و|یا|یک|من|میشه|است|سوال|سؤال|ساده|پیچیده|خیلی|برای)$/;
    var words=n.split(/[\s،؟?؛:()]+/).filter(function(w){return w.length>2&&!stop.test(w);});
    return bank.map(function(b){
      var title=normalize(b.conceptTag||'').toLowerCase(),topic=normalize(b.topic||'').toLowerCase(),body=normalize(b.reasoning||'').toLowerCase();
      var score=words.reduce(function(s,w){return s+(title.indexOf(w)>=0?4:topic.indexOf(w)>=0?2:body.indexOf(w)>=0?1:0);},0);
      return {item:b,score:score,exact:title.length>3&&n.indexOf(title)>=0};
    }).filter(function(s){return s.exact||s.score>=8;}).sort(function(a,b){return b.score-a.score;}).slice(0,2);
  }
  function canHandle(text){
    var q=normalize(text);
    if(last.length && /^(خلاصه اش کن|خلاصه کن|ساده تر بگو|کوتاه ترش کن|منبعش چیه)[؟?]?$/.test(q))return true;
    return /^[\d\s.+*/^()%eE\-×÷]+$/.test(q)||/[xyz].*=|=.*[xyz]/.test(q)||
      /(محاسبه|حساب کن|حاصل).*\d/.test(q)||
      /(تحلیل جامع|تحلیل دقیق|برنامه دقیق|برنامه شخصی)/.test(q)||
      localSources(q).length>0||
      /(اثبات|پیچیده|فلسفه|برنامه نویسی|فیزیک|اقتصاد|حقوق|پزشکی|تاریخ|مسئله چند|سوال چند)/.test(q);
  }
  function answerOne(text){
    var q=normalize(text),style=root.Settings&&root.Settings.get('answerStyle')||'balanced';
    if(last.length && /^(خلاصه اش کن|خلاصه کن|ساده تر بگو|کوتاه ترش کن|منبعش چیه)[؟?]?$/.test(q)){
      var prev=last[last.length-1];
      if(/منبع/.test(q))return {text:prev.text.indexOf('منبع:')>=0?prev.text.slice(prev.text.indexOf('منبع:')):'این نتیجه از محاسبه‌ی عددی یا داده‌های داخل اپ آمده، نه جست‌وجوی وب. برای ادعای تخصصی بیرون از منابع این نسخه، منبع مستقلی ندارم.',actions:[]};
      var plain=prev.text.split('\n\nمنبع:')[0];
      var pieces=plain.split(/(?:\n|[.!؟])+/).filter(function(x){return x.trim();});
      return {text:pieces.slice(0,/ساده/.test(q)?3:2).join('\n')+(prev.text.indexOf('داده')>=0?'\nاین جمع‌بندی همان داده‌های قبلی است.':''),actions:[]};
    }
    if(/[xyz].*=|=.*[xyz]/.test(q)){
      try{var s=solveLinear(q);return {text:s.variables.map(function(v,i){return v+' = '+fmt(s.values[i]);}).join('، ')+'\nجواب با جایگذاری در تمام معادلات بررسی شد.'+(style==='deep'?'\nروش: حذف گاوسی با انتخاب محور و بررسی خطای باقی‌مانده.':''),intent:'math',actions:[]};}
      catch(e){return {text:e.message,intent:'clarify',actions:[]};}
    }
    if(/^[\d\s.+*/^()%eE\-]+$/.test(q)||/(محاسبه|حساب کن|حاصل).*\d/.test(q)){
      try{var r=calculate(extractExpression(q));return {text:fmt(r.value)+(style!=='short'?'\nعبارت: '+r.expression+'\nاول پرانتز و توان، بعد ضرب و تقسیم، سپس جمع و تفریق. محاسبه عددی است؛ اعشار ممکن است گرد شود.':''),intent:'math',actions:[]};}
      catch(e){return {text:e.message,intent:'clarify',actions:[]};}
    }
    if(/(تحلیل جامع|تحلیل دقیق|برنامه دقیق|برنامه شخصی)/.test(q)){
      var st=root.CaspierData.state,m=Object.entries(st.mastery||{}).sort(function(a,b){return a[1]-b[1];}),goal=+root.Settings.get('dailyGoal')||30;
      var weak=m.slice(0,3),unit=Math.floor(goal/(weak.length||1));
      var live=st.adaptive&&st.adaptive.attempts||[];
      return {text:'برای '+fmt(goal)+' دقیقه، این تقسیم را پیشنهاد می‌کنم:\n'+weak.map(function(t,i){return t[0]+': '+fmt(i===weak.length-1?goal-unit*i:unit)+' دقیقه (تسلط ثبت‌شده '+fmt(t[1])+'٪).';}).join('\n')+
        '\nدر هر بخش، یک مرور کوتاه و چند سؤال؛ زمان کل را بیشتر نکن.'+
        (live.length?'\nاین یک پیشنهاد بر پایه‌ی داده‌های ثبت‌شده است، نه پیش‌بینی نتیجه‌ی آزمون.':'\nهنوز پاسخ کافی از خودت ندارم؛ درصدهای پایه نمایشی‌اند. بعد از چند تمرین، برنامه قابل‌اتکاتر می‌شود.'),
        intent:'plan',actions:['چک لیست بساز','تایمر '+goal+' دقیقه','برو به پیشرفت']};
    }
    var sources=localSources(q);
    if(sources.length){
      var compare=/(مقایسه|تفاوت|فرق)/.test(q);
      if(!compare)sources=sources.slice(0,1);
      var out=(style==='short'?'': ['اصل ماجرا اینه:\n','این بخش رو جدا کنیم:\n','نکته‌ی تعیین‌کننده:\n'][seq++%3])+sources.map(function(s){var b=s.item;
        return b.conceptTag+'\n'+b.reasoning+(style==='deep'?'\nدام رایج: '+b.whyTempting:'');
      }).join('\n\n');
      out+='\n\nمنبع: توضیح‌های تألیفی بانک زیست داخل کاسپیر. این پاسخ فقط همین بخش‌های موجود را پوشش می‌دهد.';
      return {text:out,intent:compare?'compare':'explain',actions:['از '+sources[0].item.topic+' سوال بپرس']};
    }
    var variants=[
      'برای پاسخ قابل‌اتکا به این موضوع، این نسخه منبع کافی ندارد. متن مسئله یا منبع موردنظرت را بفرست؛ پاسخ حدسی را به‌جای جواب تخصصی نمی‌گذارم.',
      'این پرسش از منابع فعلی کاسپیر بیرون است. اگر مسئله‌ی عددی است، عبارت یا معادلات کامل را بفرست؛ اگر تخصصی است، متن مرجع لازم دارم.',
      'سؤال را می‌شود دقیق‌تر بررسی کرد، اما نه با بانک محدود این نسخه. شرایط، داده‌ها و بخش مشخصی که می‌خواهی حل شود را بفرست.'
    ];
    return {text:variants[seq++%variants.length],intent:'clarify',weak:true,actions:[]};   /* weak: «I don't have a source» — the app asks the web before showing this */
  }
  function answer(text){
    var q=String(text||'').slice(0,12000),parts=q.split(/\n|؛/).map(function(x){return x.trim();}).filter(Boolean);
    /* Equations belong to one system, not separate independent answers. */
    var res;
    if(parts.length>1&&parts.length<=4&&!/[xyz].*=|=.*[xyz]/.test(normalize(q))){
      var replies=parts.map(answerOne);res={text:replies.map(function(r,i){return fmt(i+1)+') '+r.text;}).join('\n\n'),intent:'compound',actions:[]};
    }else res=answerOne(q);
    last.push({question:q,text:res.text});if(last.length>12)last.shift();
    return res;
  }
  root.CaspierReasoning=Object.freeze({answer:answer,canHandle:canHandle,calculate:calculate,solveLinear:solveLinear,
    sources:localSources,history:function(){return last.slice();}});
})(window);
