// VPES Track: turns the ULETrack page into the VPES one.
//
// MUST rules change how the page behaves (sign-in, saved session, no self
// sign-up). If ULETrack's code changes and one of them no longer matches, the
// VPES page refuses to open instead of acting like the ULE one. To fix it,
// update the rule here. SWAP rules are wording and color only.
//
// What each side can see is enforced by the database (security/stage6), not here.
(function(root){
  var HERE = (typeof location!=='undefined') ? location.origin+location.pathname.replace(/[^\/]*$/,'') : '';
  var HOST = HERE.replace(/^https?:\/\//,'').replace(/\/$/,'');
  var NAME='Villa Park Electrical Supply';

  var MUST=[
    // sign in to the VPES side
    ["sbRpc('app_login', {", "sbRpc('app_login_vpes', {"],
    ["const PAGE_SIDE='ule';", "const PAGE_SIDE='vpes';"],
    // keep the two sides' sign-ins apart in the same browser
    ["'ule-session'", "'vpes-session'"],
    ["'ule-requester'", "'vpes-requester'"],
    ["'ule-theme'", "'vpes-theme'"],
    // don't create ULE's sample job here
    ["if(currentUser && currentUser.role==='admin' && !jobs.find(j=>j.id===DEFAULT_JOB_ID)){", "if(false){"],
    // staff create every login: no sign-up link (Admin hides invite links when PAGE_SIDE is vpes)
    [/<div class="login-footer">New to ULETrack\?[\s\S]*?<\/div>/, ''],
    [/get\('invite'\)/g, "get('-')"],
    // Chrome can skip these libraries on slow phones unless they load async (the page waits for them where needed)
    [/<script src="(?=https:\/\/cdn)/g, '<script async src="'],
    // letterhead on release acknowledgements
    [/const ULE=\['ULE GROUP',[^\]]*\];/, "const ULE=['VILLA PARK ELECTRICAL SUPPLY','420 W. NORTH AVE','ADDISON, IL 60101','Phone (630) 629-3990','vpes.net'];"],
    [/const ACK_LOGO='data:image\/png;base64,[^']*';/, "const ACK_LOGO='"+HERE+"brand/logo-print.png';"],
    [/(<img class="logo-print" src=")data:image\/png;base64,[^"]*"/, '$1'+HERE+'brand/logo-print.png"'],
    ['.co img{width:84px;', '.co img{width:190px;']
  ];

  var SWAP=[
    [/<link rel="icon"[^>]*>/, '<link rel="icon" type="image/png" href="'+HERE+'brand/favicon-32.png">'],
    [/<link rel="apple-touch-icon"[^>]*>/, '<link rel="apple-touch-icon" href="'+HERE+'brand/apple-touch-icon.png"><meta name="robots" content="noindex">'],
    ['<title>ULETrack · by ULE Group</title>', '<title>VPES Track · '+NAME+'</title>'],
    ['ULETrack — by ULE Group', 'VPES Track — '+NAME],
    ['ULE Group · Powered by Partnerships', 'Proudly Serving Chicagoland Since 1973'],
    ['ULE Group · Release Management Platform', NAME+' · A ULE\u00a0Group Company'],
    ['ULE Group · ULETrack', NAME+' · VPES Track'],
    ['ULETrack · uletrack.com', 'VPES Track · '+HOST],
    ['>ULE GROUP<', '>'+NAME.toUpperCase()+'<'],
    [/(alt="ULE Group" ?)+/g, 'alt="'+NAME+'" '],
    ["' · ':'')+'ULE Group'", "' · ':'')+'"+NAME+"'"],
    [/201-555-0123/g, '630-555-0123'],
    // pasted BOM: keep wire lines like "#12 THHN" (ULETrack skips every line that starts with #)
    ["!l.startsWith('#')", "!/^#(?!\\s?\\d)/.test(l)"],
    ['you@ulegroup.com', 'you@vpes.net'],
    ["ULE Group's", "VPES's"], ['ULE Group', 'VPES'],
    ['ULE rep', 'VPES rep'], ['ULETrack', 'VPES Track'],
    // colors: VPES Brand Guidelines 2026
    [/#0C4DA2/gi,'#224289'], [/#063D85/gi,'#15295A'], [/#3D6FB8/gi,'#3F63AE'], [/#FBCA0F/gi,'#FAD02C'],
    [/#eaf1fb/gi,'#E8EDF7'], [/#b9cdea/gi,'#B4C2E2'],
    [/rgba\(12,77,162,/g,'rgba(34,66,137,'], [/rgba\(6,61,133,/g,'rgba(21,41,90,'], [/rgba\(251,202,15,/g,'rgba(250,208,44,'],
    [/FF0C4DA2/g,'FF224289'], [/FFFBCA0F/g,'FFFAD02C'], [/FFE8F0FA/g,'FFE8EDF7'],
    // fonts
    [/family=Public\+Sans:[^&]*/g, 'family=Barlow+Semi+Condensed:wght@600;700;800&family=Source+Sans+3:wght@400;500;600;700;800'],
    [/'Public Sans'/g, "'Source Sans 3'"]
  ];

  var CSS = `<style>
:root{--spark:#D52925;--head:'Barlow Semi Condensed','Source Sans 3',Helvetica,Arial,sans-serif}
body{font-size:15px}
.header-job,.hero-job,.login-title,.login-brand h1,.no-job-title,.modal-title,.section-title,.adm-head h2,.ch-stats b,.metric-value,.hero-pct,.sidebar-app-label{font-family:var(--head)}
.login-brand h1{font-size:clamp(32px,3.4vw,46px);line-height:1.08;text-transform:uppercase;letter-spacing:.005em}
.login-title{font-size:27px}
.section-title{font-size:19px}
.section-title::before,#my-requests .section-title>span:first-child::before{background:var(--spark)}
.login-brand{background:linear-gradient(170deg,#15295A,#224289 70%)!important}
[data-theme="dark"] .section-title::before{background:var(--spark)}
.login-brand-logo img{width:300px!important;max-width:100%}
.login-split .login-logo img{width:250px!important;max-width:100%}
.sidebar-logo img.logo-brand{width:100%;max-width:218px}
[data-theme="dark"] .login-logo img{content:url('${HERE}brand/logo-onblue.png')}
[data-theme="dark"]{--blue:#8FA8E6;--blue-strong:#B4C2E2;--blue-bg:#17244A;--blue-border:#2E4380}
</style>`;

  function apply(html, rule, must){
    var from=rule[0], to=rule[1];
    var hit = typeof from==='string' ? html.indexOf(from)>-1 : new RegExp(from.source,from.flags.replace('g','')).test(html);
    if(!hit){
      if(must){ var e=new Error('VPES rule no longer matches ULETrack: '+from); e.vpesRule=true; throw e; }
      console.warn('VPES branding rule had nothing to change:', from); return html;
    }
    return typeof from==='string' ? html.split(from).join(to) : html.replace(from,to);
  }

  root.vpesBrand=function(html){
    MUST.forEach(function(r){ html=apply(html,r,true); });
    SWAP.forEach(function(r){ html=apply(html,r,false); });
    html=apply(html,['</head>\n<body>', CSS+'\n</head>\n<body>'],true);
    return html;
  };
})(typeof window!=='undefined'?window:globalThis);
