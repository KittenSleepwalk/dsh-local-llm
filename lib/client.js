/**
 * Web 客户端半：设置页「本地语言模型」分区 + 会话头部快捷卸载按钮。
 *
 * 只做展示与两个动作（立即卸载 / 立即加载），全部走宿主 HTTP：
 *   GET  /dsh-local-llm/api/state
 *   POST /dsh-local-llm/api/unload
 *   POST /dsh-local-llm/api/load
 *
 * 这里不调用 LLM、不做显存判断 —— 判定全部在宿主侧用规则完成。
 */
window.__ModuleLoader__.load({
  id: '@kittensleepwalk/dsh-local-llm',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useCallback = React.useCallback
    var useRef = React.useRef

    // ─── settings-page-ui v1.1.4 · 唯一样式源（templates/kit 原样粘贴，勿手改） ───
/*!
 * settings-page-ui · 单文件组件库（v1.1.4）
 * 由 scripts/build-kit.mjs 生成；请改 templates/components/*.js 或 templates/styles/settings-page-ui.css 后重新生成。
 *
 * DSH 插件内用法（无需构建器，整段粘贴到 client.js 的 factory 模块作用域）：
 *   var spu = createSettingsPageUI(React);
 *   var PageFrame = spu.PageFrame;
 *   var PageHeader = spu.PageHeader;
 *   var unmountCss = mountSettingsPageUIStyle(document, 'my-plugin-settings-style');
 *   // 渲染：React.createElement(PageFrame, null, React.createElement(PageHeader, { title: '…' }))
 *   // 卸载插件时调用 unmountCss() 移除样式。
 *
 * 独立页面/其他宿主：在 .spu-frame 上提供 --dsw-alias-*（或 --dsh-*）主题令牌，或使用
 * preview/preview.html 里的示例令牌。样式类名统一以 spu- 开头。
 */
var SETTINGS_PAGE_UI_VERSION = "1.1.4";
var SETTINGS_PAGE_UI_CSS = "/*\n * 设置页 UI 标准 · 唯一样式源\n * 约定：所有选择器都位于 .spu-frame 作用域；颜色一律引用 --spu-* 令牌。\n * 组件不得自行添加同义词类名；修改后运行 node scripts/build-kit.mjs 重新生成 kit。\n */\n.spu-frame{--spu-line:var(--dsw-alias-border-l2,rgba(127,127,127,.24));--spu-fill:var(--dsw-alias-fill-subtle,rgba(127,127,127,.055));--spu-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.11));--spu-text:var(--dsw-alias-label-primary,var(--dsh-text-primary,inherit));--spu-muted:var(--dsw-alias-label-secondary,var(--dsh-text-secondary,#6b7280));--spu-ok:var(--dsw-alias-state-success-primary,#16a34a);--spu-danger:var(--dsw-alias-danger,#dc2626);--spu-menu:var(--dsw-alias-bg-elevated,var(--dsh-bg-elevated,Canvas));--spu-shadow-soft:0 2px 6px rgba(0,0,0,.2);--spu-shadow-menu:0 10px 28px rgba(0,0,0,.16);position:relative;box-sizing:border-box;width:100%;max-width:960px;margin:0 auto;padding:0 24px 48px;color:var(--spu-text);font-size:13px;line-height:1.55;text-align:left;font-variant-numeric:tabular-nums}\n.spu-frame *,.spu-frame *::before,.spu-frame *::after{box-sizing:border-box}\n.spu-frame .spu-header{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;padding:8px 0 18px;border-bottom:1px solid var(--spu-line)}\n.spu-frame .spu-title{margin:0 0 6px;font-size:24px;line-height:1.25;font-weight:600;letter-spacing:.01em}\n.spu-frame .spu-lede{margin:0;max-width:60ch;color:var(--spu-muted);font-size:13px}\n.spu-frame .spu-mark-slot{flex:0 0 auto;display:block;width:66px;height:66px;border-radius:50%;overflow:hidden;filter:drop-shadow(var(--spu-shadow-soft));user-select:none}\n.spu-frame .spu-mark-slot>*{display:block;width:100%;height:100%;object-fit:cover}\n.spu-frame .spu-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin:26px 0 10px}\n.spu-frame .spu-section-title{margin:0;font-size:14px;font-weight:600;letter-spacing:.02em}\n.spu-frame .spu-section-aside{color:var(--spu-muted);font-size:12px;white-space:nowrap}\n.spu-frame .spu-panel{border:1px solid var(--spu-line);border-radius:14px;background:var(--spu-fill)}\n.spu-frame .spu-panel-pad{padding:16px 18px}\n.spu-frame .spu-row{display:grid;grid-template-columns:minmax(180px,1fr) minmax(220px,1.1fr);gap:10px 24px;align-items:center;padding:14px 18px;border-bottom:1px solid var(--spu-line)}\n.spu-frame .spu-row:last-child{border-bottom:0}\n.spu-frame .spu-row-main{display:flex;align-items:flex-start;gap:10px;min-width:0}\n.spu-frame .spu-row-name{font-size:13px;font-weight:600;line-height:1.4}\n.spu-frame .spu-row-desc{color:var(--spu-muted);font-size:12px;line-height:1.5;margin-top:2px;overflow-wrap:anywhere}\n.spu-frame .spu-row-control{display:flex;flex-direction:column;align-items:flex-start;gap:5px;min-width:0}\n.spu-frame .spu-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}\n.spu-frame .spu-status-dot{width:8px;height:8px;border-radius:50%;margin-top:6px;background:var(--spu-muted);flex:0 0 auto}\n.spu-frame .spu-status-dot[data-tone=ok]{background:var(--spu-ok);box-shadow:0 0 0 3px color-mix(in srgb,var(--spu-ok) 13%,transparent)}\n.spu-frame .spu-status-dot[data-tone=error]{background:var(--spu-danger)}\n.spu-frame .spu-segmented{display:inline-flex;align-items:center;gap:2px;max-width:100%;padding:3px;border:1px solid var(--spu-line);border-radius:999px;background:var(--spu-fill)}\n.spu-frame .spu-segmented-btn{appearance:none;-webkit-appearance:none;border:0;border-radius:999px;background:transparent;color:var(--spu-muted);font:inherit;font-size:12px;line-height:1;padding:8px 12px;cursor:pointer;white-space:nowrap;transition:background 140ms ease,color 140ms ease}\n.spu-frame .spu-segmented-btn:hover:not(:disabled){color:var(--spu-text);background:var(--spu-hover)}\n.spu-frame .spu-segmented-btn[data-active=true]{background:color-mix(in srgb,var(--spu-ok) 12%,transparent);color:var(--spu-ok);font-weight:600}\n.spu-frame .spu-segmented-btn:disabled{opacity:.52;cursor:default}\n.spu-frame .spu-btn{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 13px;border:1px solid var(--spu-line);border-radius:8px;background:transparent;color:var(--spu-text);font:inherit;font-size:12px;font-weight:500;line-height:1;cursor:pointer;white-space:nowrap;transition:background 140ms ease,border-color 140ms ease}\n.spu-frame .spu-btn:hover:not(:disabled){background:var(--spu-hover)}\n.spu-frame .spu-btn[data-primary=true]{border-color:color-mix(in srgb,var(--spu-ok) 40%,var(--spu-line));background:color-mix(in srgb,var(--spu-ok) 8%,transparent);color:var(--spu-ok)}\n.spu-frame .spu-btn[data-primary=true]:hover:not(:disabled){background:color-mix(in srgb,var(--spu-ok) 14%,transparent)}\n.spu-frame .spu-btn:disabled{opacity:.48;cursor:default}\n.spu-frame .spu-btn:focus-visible,.spu-frame .spu-segmented-btn:focus-visible,.spu-frame .spu-select:focus-visible,.spu-frame .spu-fold-head:focus-visible{outline:2px solid color-mix(in srgb,var(--spu-ok) 65%,var(--spu-text));outline-offset:2px}\n.spu-frame .spu-select-wrap{position:relative;min-width:0;width:100%}\n.spu-frame .spu-select{appearance:none;-webkit-appearance:none;display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;min-width:0;height:36px;padding:0 11px;border:1px solid var(--spu-line);border-radius:9px;background:var(--spu-menu);color:var(--spu-text);font:inherit;font-size:12px;line-height:1;cursor:pointer;text-align:left;transition:background 140ms ease,border-color 140ms ease}\n.spu-frame .spu-select:hover:not(:disabled){background:var(--spu-hover)}\n.spu-frame .spu-select[aria-expanded=true]{border-color:color-mix(in srgb,var(--spu-ok) 48%,var(--spu-line));background:var(--spu-hover)}\n.spu-frame .spu-select:disabled{opacity:.48;cursor:default}\n.spu-frame .spu-select-value{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.spu-frame .spu-select-value[data-placeholder=true]{color:var(--spu-muted)}\n.spu-frame .spu-chevron{flex:0 0 auto;width:6px;height:6px;margin:0 2px 3px 0;border-right:1.5px solid var(--spu-muted);border-bottom:1.5px solid var(--spu-muted);transform:rotate(45deg);transition:transform 120ms ease,margin 120ms ease}\n.spu-frame .spu-select[aria-expanded=true] .spu-chevron,.spu-frame .spu-fold[data-open=true] .spu-chevron{transform:rotate(225deg);margin-bottom:-2px}\n.spu-frame .spu-select-menu{position:absolute;left:0;right:0;top:calc(100% + 6px);z-index:30;padding:4px;border:1px solid var(--spu-line);border-radius:11px;background:var(--spu-menu);box-shadow:var(--spu-shadow-menu);max-height:240px;overflow:auto}\n.spu-frame .spu-select-option{appearance:none;-webkit-appearance:none;display:flex;width:100%;align-items:center;justify-content:space-between;gap:12px;padding:8px 9px;border:0;border-radius:8px;background:transparent;color:var(--spu-text);font:inherit;font-size:12px;line-height:1.3;text-align:left;cursor:pointer}\n.spu-frame .spu-select-option:hover,.spu-frame .spu-select-option:focus-visible{background:var(--spu-hover);outline:2px solid color-mix(in srgb,var(--spu-ok) 55%,transparent);outline-offset:-2px}\n.spu-frame .spu-select-option:disabled{opacity:.45;cursor:default;background:transparent}\n.spu-frame .spu-select-option[data-selected=true]{color:var(--spu-ok)}\n.spu-frame .spu-option-main{display:flex;flex-direction:column;gap:2px;min-width:0}\n.spu-frame .spu-option-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}\n.spu-frame .spu-select-option[data-selected=true] .spu-option-name{font-weight:600}\n.spu-frame .spu-option-meta{font-size:11px;color:var(--spu-muted);font-weight:400}\n.spu-frame .spu-option-check{flex:0 0 auto;font-size:11px}\n.spu-frame .spu-hint{font-size:11px;line-height:1.45;color:var(--spu-muted);overflow-wrap:anywhere}\n.spu-frame .spu-hint[data-tone=error]{color:var(--spu-danger)}\n.spu-frame .spu-hint[data-tone=success]{color:var(--spu-ok)}\n.spu-frame .spu-notice{margin-top:12px;padding:10px 12px;border:1px solid var(--spu-line);border-radius:10px;color:var(--spu-muted);background:var(--spu-fill);font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}\n.spu-frame .spu-notice[data-tone=error]{border-color:color-mix(in srgb,var(--spu-danger) 35%,var(--spu-line));color:var(--spu-danger);background:color-mix(in srgb,var(--spu-danger) 7%,transparent)}\n.spu-frame .spu-notice[data-tone=success]{border-color:color-mix(in srgb,var(--spu-ok) 35%,var(--spu-line));color:var(--spu-ok);background:color-mix(in srgb,var(--spu-ok) 7%,transparent)}\n.spu-frame .spu-empty{display:flex;align-items:flex-start;gap:10px;padding:18px;color:var(--spu-muted);font-size:12px}\n.spu-frame .spu-empty-mark{flex:0 0 auto;display:block;width:22px;height:22px;opacity:.85}\n.spu-frame .spu-empty-mark>*{display:block;width:100%;height:100%;object-fit:contain}\n.spu-frame .spu-empty-main{min-width:0}\n.spu-frame .spu-empty-title{color:var(--spu-text);font-size:12px;font-weight:600;line-height:1.5;overflow-wrap:anywhere}\n.spu-frame .spu-empty-desc{margin-top:2px;color:var(--spu-muted);font-size:12px;line-height:1.55;overflow-wrap:anywhere}\n.spu-frame .spu-empty-action{margin-top:10px}\n.spu-frame .spu-fold{margin-top:16px;border:1px solid var(--spu-line);border-radius:14px;background:var(--spu-fill)}\n.spu-frame .spu-fold-head{appearance:none;-webkit-appearance:none;display:flex;align-items:center;gap:10px;width:100%;padding:12px 16px;border:0;border-radius:14px;background:transparent;color:var(--spu-text);font:inherit;text-align:left;cursor:pointer}\n.spu-frame .spu-fold-head:hover{background:var(--spu-hover)}\n.spu-frame .spu-fold-title{font-size:12px;font-weight:600}\n.spu-frame .spu-fold-meta{display:inline-flex;align-items:center;gap:12px;margin-left:auto}\n.spu-frame .spu-fold-summary{color:var(--spu-muted);font-size:11px;white-space:nowrap}\n.spu-frame .spu-fold-body{padding:0 16px 14px 48px;color:var(--spu-muted);font-size:12px;line-height:1.65}\n.spu-frame .spu-fold-body p{margin:0;max-width:74ch}\n@media (max-width:720px){\n.spu-frame{padding:0 16px 40px}\n.spu-frame .spu-header{gap:16px}\n.spu-frame .spu-title{font-size:20px}\n.spu-frame .spu-mark-slot{width:54px;height:54px}\n.spu-frame .spu-row{grid-template-columns:1fr;gap:8px;padding:13px 16px}\n.spu-frame .spu-panel-pad{padding:14px 16px}\n.spu-frame .spu-fold-body{padding-left:16px}\n}\n@media (prefers-reduced-motion:reduce){\n.spu-frame .spu-segmented-btn,.spu-frame .spu-btn,.spu-frame .spu-select,.spu-frame .spu-chevron{transition:none}\n}";

/*
 * PageFrame（页框）
 * 作用：设置页的根容器，提供 .spu-frame 样式作用域与版心（最大 960px）。
 * 用法：把整页内容放进 PageFrame；框架外不要再写任何 .spu-* 类名。
 * 参数：
 *   children  页面内容（通常是 PageHeader、SectionHead、Panel、Fold 等）。
 */
function createPageFrame(React) {
  return function PageFrame(props) {
    return React.createElement(
      'section',
      { className: 'spu-frame' },
      props.children
    );
  };
}

/*
 * PageHeader（页头）
 * 作用：页面标题、引导语与徽记位。一个页面只出现一次。
 * 参数：
 *   title      页面标题（必填，字符串，建议 6–14 字）
 *   lede       标题下的一句引导语（可选，建议 10–40 字）
 *   mark       徽记节点（可选；原尺寸 PNG 或 SVG；由插件提供）
 *   markLabel  徽记的无障碍名称（可选；没有名称时视为装饰）
 * 约束：徽记只在这里出现一次；不要在别处重复放品牌图。
 */
function createPageHeader(React) {
  return function PageHeader(props) {
    var mark = props.mark
      ? React.createElement(
          'span',
          {
            className: 'spu-mark-slot',
            role: props.markLabel ? 'img' : undefined,
            'aria-label': props.markLabel || undefined,
            'aria-hidden': props.markLabel ? undefined : 'true',
          },
          props.mark
        )
      : null;

    return React.createElement(
      'header',
      { className: 'spu-header' },
      React.createElement(
        'div',
        null,
        React.createElement('h2', { className: 'spu-title' }, props.title),
        props.lede
          ? React.createElement('p', { className: 'spu-lede' }, props.lede)
          : null
      ),
      mark
    );
  };
}

/*
 * BrandMarkSlot（徽记位）
 * 作用：在任意位置放一个 66px 的圆形徽记（移动端 54px）。
 * 参数：
 *   children  徽记节点（必填；<img>、<svg> 等）
 *   label     无障碍名称（可选；缺省视为装饰，加 aria-hidden）
 * 约定：品牌徽记只应出现在 PageHeader 中；本组件供确实需要独立徽记位的场景使用。
 */
function createBrandMarkSlot(React) {
  return function BrandMarkSlot(props) {
    return React.createElement(
      'span',
      {
        className: 'spu-mark-slot',
        role: props.label ? 'img' : undefined,
        'aria-label': props.label || undefined,
        'aria-hidden': props.label ? undefined : 'true',
      },
      props.children
    );
  };
}

/*
 * NavigationMark（导航徽）
 * 作用：设置菜单栏（设置导航）里的图标。用 CSS mask 承接颜色：
 *       线稿层随宿主导航文字 currentColor（浅色/深色自动适配），
 *       可选的强调层（如橙色火焰）用固定 accentColor 叠在上方。
 * 参数：
 *   src          基础层图标 URL（必填；透明底 alpha 蒙版 PNG 或 SVG，任意宽高比）
 *   size         像素尺寸（可选，默认 16；仅正数生效）
 *   accentSrc    可选：强调层蒙版 URL；不传则只渲染单色 src 层（向后兼容）
 *   accentColor  可选：强调层颜色；默认 '#F47910'（默认 logo 的橙焰色），自己换图时传自己的颜色
 * 约定：
 *   - 图标是装饰性的，总是 aria-hidden；读屏名称由宿主设置导航的文字提供。
 *   - 所有样式内联，因为该组件渲染在 .spu-frame 之外的宿主 chrome；
 *     不依赖外部 CSS，也不在组件里写死资源路径（默认强调色除外）。
 *   - 蒙版由 mask-size:contain 居中显示；请先裁掉多余的透明边（可留 0–3% 安全边），
 *     否则 16px 槽位里图形会显小。非方形蒙版会在槽位内自然留出上下或左右空隙。
 *   - 只用于菜单栏/导航图标；页面里的完整彩色徽记用 PageHeader.mark。
 */
function createNavigationMark(React) {
  function maskUrl(src) {
    // \u0022 = 双引号，\u005c = 反斜杠；避免正则字面量里的引号干扰静态审计的注释剥离。
    return 'url("' + String(src).replace(/[\u0022\u005c]/g, '\\$&') + '")';
  }

  function layerStyle(mask, backgroundColor) {
    return {
      position: 'absolute',
      top: 0,
      left: 0,
      width: '100%',
      height: '100%',
      backgroundColor: backgroundColor,
      WebkitMaskImage: mask,
      maskImage: mask,
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      WebkitMaskPosition: 'center',
      maskPosition: 'center',
      WebkitMaskSize: 'contain',
      maskSize: 'contain',
    };
  }

  return function NavigationMark(props) {
    var src = props && props.src;
    if (!src) {
      if (typeof console !== 'undefined') console.warn('[spu] NavigationMark 需要 src。');
      return null;
    }
    var size = props && Number(props.size) > 0 ? Number(props.size) : 16;
    var mask = maskUrl(src);
    var accentSrc = props && props.accentSrc;

    // 单层（原有用法）：外层直接带 mask + currentColor。
    if (!accentSrc) {
      return React.createElement('span', {
        className: 'spu-nav-mark',
        'aria-hidden': 'true',
        style: {
          display: 'inline-block',
          width: size,
          height: size,
          flex: '0 0 auto',
          verticalAlign: 'middle',
          backgroundColor: 'currentColor',
          WebkitMaskImage: mask,
          maskImage: mask,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
          maskPosition: 'center',
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
        },
      });
    }

    // 双层（线稿 + 强调色）：外层定尺寸，内层各用一张 alpha 蒙版。
    var accentColor = props && props.accentColor ? String(props.accentColor) : '#F47910';
    var accentMask = maskUrl(accentSrc);
    return React.createElement('span', {
      className: 'spu-nav-mark',
      'aria-hidden': 'true',
      style: {
        position: 'relative',
        display: 'inline-block',
        width: size,
        height: size,
        flex: '0 0 auto',
        verticalAlign: 'middle',
      },
    },
      React.createElement('span', {
        className: 'spu-nav-mark-line',
        'aria-hidden': 'true',
        style: layerStyle(mask, 'currentColor'),
      }),
      React.createElement('span', {
        className: 'spu-nav-mark-flame',
        'aria-hidden': 'true',
        style: layerStyle(accentMask, accentColor),
      })
    );
  };
}

/*
 * SectionHead（章节签）
 * 作用：给一组面板/行一个章节标题，右侧可放数量或补充说明。
 * 参数：
 *   title  章节标题（必填）
 *   aside  右侧补充说明（可选，字符串或节点；与 count 二选一）
 *   count  右侧数量（可选，数字；等价于 aside）
 */
function createSectionHead(React) {
  return function SectionHead(props) {
    var meta =
      props.aside !== undefined && props.aside !== null
        ? props.aside
        : props.count;
    return React.createElement(
      'div',
      { className: 'spu-section-head' },
      React.createElement('h3', { className: 'spu-section-title' }, props.title),
      meta !== undefined && meta !== null
        ? React.createElement('span', { className: 'spu-section-aside' }, meta)
        : null
    );
  };
}

/*
 * Panel（面板）
 * 作用：承载一组 Row、空态或一段说明的容器；用边框分组，不再嵌套卡片。
 * 参数：
 *   children  面板内容（必填）
 *   padded    为 true 时给面板加统一内边距；里面放 Row 时保持 false（默认）
 *   label     面板的无障碍名称（可选；作为 group 的 aria-label）
 */
function createPanel(React) {
  return function Panel(props) {
    return React.createElement(
      'div',
      {
        className: 'spu-panel' + (props.padded ? ' spu-panel-pad' : ''),
        role: props.label ? 'group' : undefined,
        'aria-label': props.label || undefined,
      },
      props.children
    );
  };
}

/*
 * Row（行）
 * 作用：一行「名称 + 说明 + 控件 + 提示」。左侧是身份与解释，右侧是操作。
 * 参数：
 *   leading     名称前的前导节点（可选；通常是 StatusDot）
 *   name        行名称（必填，字符串或节点）
 *   description 名称下的说明（可选）
 *   control     右侧控件（可选；通常是 SegmentedActions / SelectMenu / Button）
 *   hint        控件下的提示（可选；字符串或节点）
 *   hintTone    提示语气：muted（默认）| error | success
 */
function createRow(React) {
  return function Row(props) {
    var hintTone = props.hintTone || 'muted';
    return React.createElement(
      'div',
      { className: 'spu-row' },
      React.createElement(
        'div',
        { className: 'spu-row-main' },
        props.leading || null,
        React.createElement(
          'div',
          null,
          React.createElement('div', { className: 'spu-row-name' }, props.name),
          props.description
            ? React.createElement(
                'div',
                { className: 'spu-row-desc' },
                props.description
              )
            : null
        )
      ),
      React.createElement(
        'div',
        { className: 'spu-row-control' },
        props.control || null,
        props.hint
          ? React.createElement(
              'span',
              { className: 'spu-hint', 'data-tone': hintTone },
              props.hint
            )
          : null
      )
    );
  };
}

/*
 * StatusDot（状态点）
 * 作用：用颜色表达运行状态；颜色之外必须有文字（名称、提示或状态文案）。
 * 参数：
 *   tone   muted（默认）| ok | error
 *   label  无障碍名称（可选；提供时朗读，缺省视为装饰）
 */
function createStatusDot(React) {
  return function StatusDot(props) {
    return React.createElement('span', {
      className: 'spu-status-dot',
      'data-tone': props.tone || 'muted',
      role: props.label ? 'img' : undefined,
      'aria-label': props.label || undefined,
      'aria-hidden': props.label ? undefined : 'true',
    });
  };
}

/*
 * Button（线钮）
 * 作用：设置页里的文字按钮；主操作全页只出现一次（variant="primary"）。
 * 参数：
 *   children  按钮文案（必填）
 *   variant   default（默认）| primary
 *   disabled  是否禁用（默认 false）
 *   onClick   点击回调
 *   title     悬停说明（可选）
 *   type      原生 type，默认 "button"
 */
function createButton(React) {
  return function Button(props) {
    return React.createElement(
      'button',
      {
        type: props.type || 'button',
        className: 'spu-btn',
        'data-primary': props.variant === 'primary' ? 'true' : 'false',
        disabled: !!props.disabled,
        title: props.title,
        onClick: props.onClick,
      },
      props.children
    );
  };
}

/*
 * SegmentedActions（分流键）
 * 作用：互斥二选一的动作开关（不是复选框，也不是模式切换）。共用一个胶囊外框。
 * 参数：
 *   label    无障碍名称（必填；供读屏说明这一组在切换什么）
 *   options  恰好两个选项：[{ id, label, disabled?, title? }, { id, label, disabled?, title? }]
 *            左右顺序固定；不要传入第三个选项，也不要传空数组。
 *   value    当前选项的 id（可选；id 不匹配时不选中任何一侧）
 *   onChange 点击可用选项时回调 (id)
 * 约束：只有正在生效的一侧使用绿色；禁用时仍保留当前激活状态。
 */
function createSegmentedActions(React) {
  return function SegmentedActions(props) {
    var options = Array.isArray(props.options) ? props.options : [];
    if (
      options.length !== 2 ||
      !options[0] ||
      !options[1] ||
      options[0].id === options[1].id
    ) {
      if (typeof console !== 'undefined' && console.error) {
        console.error('[spu] SegmentedActions 需要恰好 2 个 id 不同的选项。');
      }
      return null;
    }
    var value = props.value;
    var valid =
      value === options[0].id || value === options[1].id ? value : null;
    return React.createElement(
      'span',
      {
        className: 'spu-segmented',
        role: 'group',
        'aria-label': props.label,
      },
      options.map(function (option) {
        var active = valid !== null && value === option.id;
        return React.createElement(
          'button',
          {
            key: option.id,
            type: 'button',
            className: 'spu-segmented-btn',
            'data-active': active ? 'true' : 'false',
            'aria-pressed': active,
            disabled: !!option.disabled,
            title: option.title,
            onClick: function () {
              if (!option.disabled && props.onChange) {
                props.onChange(option.id);
              }
            },
          },
          option.label
        );
      })
    );
  };
}

/*
 * SelectMenu（溪选）
 * 作用：下拉单选控件，替代原生 <select>；选项可带一行补充信息。
 * 参数：
 *   label       无障碍名称（必填；也是展开后 listbox 的名称）
 *   value       已选选项 id（可选）
 *   options     选项数组 [{ id, name, meta?, title?, disabled? }]；空数组时控件禁用
 *   placeholder 没有选中项或没有可选项时展示的文案（建议始终传入）
 *   disabled    是否禁用（默认 false）
 *   onChange    选中变化时回调 (id)；重复选中不会触发
 * 键盘：Enter/Space 展开；↑/↓ 移动并循环；Home/End 到首尾；Esc 关闭并把焦点还给触发器。
 * 其它：点击菜单外部关闭；关闭后焦点回到触发器；不使用原生 <select>。
 */
function createSelectMenu(React) {
  return function SelectMenu(props) {
    var options = Array.isArray(props.options) ? props.options : [];
    var disabled = !!props.disabled || options.length === 0;
    var state = React.useState(false);
    var openState = state[0];
    var setOpen = state[1];
    var rootRef = React.useRef(null);
    var triggerRef = React.useRef(null);
    var optionRefs = React.useRef([]);
    var isOpen = openState && !disabled;
    var selected = null;
    var i;
    for (i = 0; i < options.length; i++) {
      if (options[i].id === props.value) {
        selected = options[i];
        break;
      }
    }

    React.useEffect(
      function () {
        if (!isOpen) return;
        var doc =
          (rootRef.current && rootRef.current.ownerDocument) || document;
        function onPointerDown(event) {
          if (rootRef.current && !rootRef.current.contains(event.target)) {
            setOpen(false);
          }
        }
        function onDocumentKeyDown(event) {
          if (event.key === 'Escape') {
            setOpen(false);
            if (triggerRef.current && triggerRef.current.focus) {
              triggerRef.current.focus();
            }
          }
        }
        doc.addEventListener('mousedown', onPointerDown);
        doc.addEventListener('keydown', onDocumentKeyDown);

        var nodes = optionRefs.current;
        var target = null;
        for (var j = 0; j < options.length; j++) {
          if (
            nodes[j] &&
            !nodes[j].disabled &&
            selected &&
            options[j].id === selected.id
          ) {
            target = nodes[j];
            break;
          }
        }
        if (!target) {
          for (var k = 0; k < options.length; k++) {
            if (nodes[k] && !nodes[k].disabled) {
              target = nodes[k];
              break;
            }
          }
        }
        if (target && target.focus) target.focus();

        return function () {
          doc.removeEventListener('mousedown', onPointerDown);
          doc.removeEventListener('keydown', onDocumentKeyDown);
        };
      },
      [isOpen]
    );

    function selectOption(option) {
      setOpen(false);
      if (option.id !== props.value && props.onChange) {
        props.onChange(option.id);
      }
      if (triggerRef.current && triggerRef.current.focus) {
        triggerRef.current.focus();
      }
    }

    function onMenuKeyDown(event) {
      var key = event.key;
      if (key === 'Escape') {
        setOpen(false);
        if (triggerRef.current && triggerRef.current.focus) {
          triggerRef.current.focus();
        }
        return;
      }
      if (
        key !== 'ArrowDown' &&
        key !== 'ArrowUp' &&
        key !== 'Home' &&
        key !== 'End'
      ) {
        return;
      }
      var nodes = [];
      for (var k = 0; k < options.length; k++) {
        var node = optionRefs.current[k];
        if (node && !node.disabled) nodes.push(node);
      }
      if (!nodes.length) return;
      event.preventDefault();
      var index = nodes.indexOf(event.target);
      if (index < 0) index = 0;
      var next = index;
      if (key === 'ArrowDown') next = (index + 1) % nodes.length;
      else if (key === 'ArrowUp') {
        next = (index - 1 + nodes.length) % nodes.length;
      } else if (key === 'Home') next = 0;
      else if (key === 'End') next = nodes.length - 1;
      if (nodes[next] && nodes[next].focus) nodes[next].focus();
    }

    var display = selected
      ? selected.name
      : props.placeholder || '';
    var triggerTitle = selected
      ? selected.title || selected.name
      : props.placeholder || undefined;

    return React.createElement(
      'div',
      { className: 'spu-select-wrap', ref: rootRef },
      React.createElement(
        'button',
        {
          type: 'button',
          ref: triggerRef,
          className: 'spu-select',
          disabled: disabled,
          'aria-haspopup': 'listbox',
          'aria-expanded': isOpen,
          'aria-label': props.label,
          title: triggerTitle,
          onClick: function () {
            if (!disabled) setOpen(!openState);
          },
        },
        React.createElement(
          'span',
          {
            className: 'spu-select-value',
            'data-placeholder': selected ? 'false' : 'true',
          },
          display
        ),
        React.createElement('span', {
          className: 'spu-chevron',
          'aria-hidden': 'true',
        })
      ),
      isOpen
        ? React.createElement(
            'div',
            {
              className: 'spu-select-menu',
              role: 'listbox',
              'aria-label': props.label,
              onKeyDown: onMenuKeyDown,
            },
            options.map(function (option, index) {
              var active = !!selected && selected.id === option.id;
              var optionTitle =
                option.title ||
                (option.meta ? option.name + ' · ' + option.meta : option.name);
              return React.createElement(
                'button',
                {
                  key: option.id,
                  ref: function (node) {
                    optionRefs.current[index] = node;
                  },
                  type: 'button',
                  role: 'option',
                  className: 'spu-select-option',
                  'aria-selected': active,
                  'data-selected': active ? 'true' : 'false',
                  disabled: !!option.disabled,
                  title: optionTitle,
                  onClick: function () {
                    selectOption(option);
                  },
                },
                React.createElement(
                  'span',
                  { className: 'spu-option-main' },
                  React.createElement(
                    'span',
                    { className: 'spu-option-name' },
                    option.name
                  ),
                  option.meta
                    ? React.createElement(
                        'span',
                        { className: 'spu-option-meta' },
                        option.meta
                      )
                    : null
                ),
                active
                  ? React.createElement(
                      'span',
                      {
                        className: 'spu-option-check',
                        'aria-hidden': 'true',
                      },
                      '✓'
                    )
                  : null
              );
            })
          )
        : null
    );
  };
}

/*
 * Notice（提示条）
 * 作用：显示一条结果/错误/说明；不承载操作按钮。
 * 参数：
 *   children  提示内容（必填；空内容不渲染）
 *   tone      error | info（默认）| success
 *   role      覆盖默认的无障碍角色；error 默认 alert，其余默认 status
 */
function createNotice(React) {
  return function Notice(props) {
    var tone = props.tone || 'info';
    var content = props.children;
    if (content === undefined || content === null || content === '' || content === false) {
      return null;
    }
    return React.createElement(
      'div',
      {
        className: 'spu-notice',
        'data-tone': tone,
        role: props.role || (tone === 'error' ? 'alert' : 'status'),
      },
      content
    );
  };
}

/*
 * EmptyState（空态）
 * 作用：说明「为什么没有内容」并给出下一步；没有内容可渲染时使用。
 * 参数：
 *   mark         空态图形（可选；小号 SVG / 图标，装饰用）
 *   title        空态标题（必填）
 *   description  原因或下一步说明（可选）
 *   action       操作节点（可选；通常是 Button）
 * 约束：mark 只是装饰，不得单独承载信息；title/description 必须写清状态。
 */
function createEmptyState(React) {
  return function EmptyState(props) {
    return React.createElement(
      'div',
      { className: 'spu-empty' },
      props.mark
        ? React.createElement(
            'span',
            { className: 'spu-empty-mark', 'aria-hidden': 'true' },
            props.mark
          )
        : null,
      React.createElement(
        'div',
        { className: 'spu-empty-main' },
        React.createElement(
          'div',
          { className: 'spu-empty-title' },
          props.title
        ),
        props.description
          ? React.createElement(
              'div',
              { className: 'spu-empty-desc' },
              props.description
            )
          : null,
        props.action
          ? React.createElement(
              'div',
              { className: 'spu-empty-action' },
              props.action
            )
          : null
      )
    );
  };
}

/*
 * Fold（折页）
 * 作用：把次要说明、补充操作收进可展开区域；页面默认折叠。
 * 参数：
 *   title       标题（必填）
 *   count       右侧摘要（可选；数量或一句说明）
 *   defaultOpen 初始是否展开（默认 false）
 *   children    展开后的内容（建议用 <p>）
 * 约束：只放说明和次要动作；关键状态、主操作不要藏进折页。
 */
function createFold(React) {
  return function Fold(props) {
    var state = React.useState(!!props.defaultOpen);
    var open = state[0];
    var setOpen = state[1];
    return React.createElement(
      'section',
      { className: 'spu-fold', 'data-open': open ? 'true' : 'false' },
      React.createElement(
        'button',
        {
          type: 'button',
          className: 'spu-fold-head',
          'aria-expanded': open,
          onClick: function () {
            setOpen(!open);
          },
        },
        React.createElement('span', { className: 'spu-fold-title' }, props.title),
        React.createElement(
          'span',
          { className: 'spu-fold-meta' },
          props.count !== undefined && props.count !== null
            ? React.createElement(
                'span',
                { className: 'spu-fold-summary' },
                props.count
              )
            : null,
          React.createElement('span', {
            className: 'spu-chevron',
            'aria-hidden': 'true',
          })
        )
      ),
      open
        ? React.createElement(
            'div',
            { className: 'spu-fold-body' },
            props.children
          )
        : null
    );
  };
}

/*
 * mountSettingsPageUIStyle（样式挂载）
 * 作用：把标准 CSS 注入当前文档一次；重复调用不会重复插入。
 * 参数：
 *   doc      目标文档（传入 document 即可）
 *   styleId  <style> 的 id，每个集成点必须唯一（如 "my-plugin-settings-style"）
 * 返回：卸载函数。只有本次真正插入的样式，卸载时才会被移除。
 * 约束：样式 id 必须唯一，避免与其他插件/页面互相覆盖；不要全局覆盖宿主样式。
 */
function mountSettingsPageUIStyle(doc, styleId) {
  if (!styleId) {
    throw new Error('[spu] mountSettingsPageUIStyle 需要唯一的 styleId。');
  }
  if (!doc) {
    return function () {};
  }
  if (
    typeof doc.getElementById !== 'function' ||
    typeof doc.createElement !== 'function'
  ) {
    throw new Error('[spu] mountSettingsPageUIStyle 需要可用的 document。');
  }
  if (doc.getElementById(styleId)) {
    return function () {};
  }
  var parent = doc.head || doc.documentElement;
  if (!parent) {
    return function () {};
  }
  var style = doc.createElement('style');
  style.id = styleId;
  style.textContent = SETTINGS_PAGE_UI_CSS;
  parent.appendChild(style);
  return function () {
    var node = doc.getElementById(styleId);
    if (node && node.parentNode) node.parentNode.removeChild(node);
  };
}

function createSettingsPageUI(React) {
  if (!React || typeof React.createElement !== 'function') {
    throw new Error('[spu] createSettingsPageUI 需要 React。');
  }
  return {
    PageFrame: createPageFrame(React),
    PageHeader: createPageHeader(React),
    BrandMarkSlot: createBrandMarkSlot(React),
    NavigationMark: createNavigationMark(React),
    SectionHead: createSectionHead(React),
    Panel: createPanel(React),
    Row: createRow(React),
    StatusDot: createStatusDot(React),
    Button: createButton(React),
    SegmentedActions: createSegmentedActions(React),
    SelectMenu: createSelectMenu(React),
    Notice: createNotice(React),
    EmptyState: createEmptyState(React),
    Fold: createFold(React),
  };
}

    var API = '/dsh-local-llm/api'
    var spu = createSettingsPageUI(React)
    var PageFrame = spu.PageFrame, PageHeader = spu.PageHeader, BrandMarkSlot = spu.BrandMarkSlot, NavigationMark = spu.NavigationMark
    var SectionHead = spu.SectionHead, Panel = spu.Panel, Row = spu.Row, StatusDot = spu.StatusDot, Button = spu.Button
    var SegmentedActions = spu.SegmentedActions, SelectMenu = spu.SelectMenu, Notice = spu.Notice, EmptyState = spu.EmptyState, Fold = spu.Fold
    var UI_ASSET = API + '/ui-asset?name='
    var UI_CSS_ID = 'dsh-local-llm-settings-ui'

    function NavigationIcon() {
      return h(NavigationMark, {
        src: UI_ASSET + 'logo-sigil-line',
        accentSrc: UI_ASSET + 'logo-sigil-flame',
        accentColor: '#F47910',
        size: 16
      })
    }

    function fmtMb(mb) {
      if (!mb && mb !== 0) return '—'
      if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB'
      return Math.round(mb) + ' MB'
    }

    function fmtSec(ms) {
      if (!ms) return '—'
      var s = Math.round(ms / 1000)
      if (s < 60) return s + ' 秒'
      return Math.round(s / 60) + ' 分钟'
    }

    function fetchJson(url, options) {
      return fetch(url, Object.assign({ headers: { Accept: 'application/json' } }, options || {})).then(function (res) {
        return res.text().then(function (text) {
          var body = null
          try {
            body = text ? JSON.parse(text) : {}
          } catch (err) {
            // 旧版插件没有这个路由时返回纯文本 "not found"，别把 JSON 解析错抛给用户
            var hint =
              res.status === 404
                ? '插件接口不可用：当前运行的插件可能还是旧版本，重启 DSH 后生效'
                : '接口返回了非 JSON 内容（HTTP ' + res.status + '）'
            body = { error: { message: hint + (text ? '：' + text.slice(0, 120) : '') } }
          }
          return { ok: res.ok, status: res.status, body: body }
        })
      })
    }

    /**
     * 跨插件「释放显存」总线（协议 v1）：放在 window 上，各插件注册自己的卸载 handler。
     * 任何一方的「释放显存」按钮调用 release() 时都会并发触发全部 handler；
     * 单个 handler 抛错或超时只记为失败，不影响其他插件。
     * 与 dsh-vision-generation/lib/client.js 内联的是同一份协议；若已有不兼容版本则不覆盖。
     */
    var VRAM_BUS_KEY = '__DSH_VRAM_RELEASE__'
    var VRAM_BUS_VERSION = 1
    var VRAM_RELEASE_TIMEOUT_MS = 12000

    function getVramBus() {
      if (typeof window === 'undefined') return null
      var existing = window[VRAM_BUS_KEY]
      if (existing) return existing.version === VRAM_BUS_VERSION ? existing : null
      var handlers = {}
      var bus = {
        version: VRAM_BUS_VERSION,
        handlers: handlers,
        register: function (id, fn) {
          if (!id || typeof fn !== 'function') return function () {}
          handlers[id] = fn
          return function () {
            if (handlers[id] === fn) delete handlers[id]
          }
        },
        release: function (timeoutMs) {
          var ids = Object.keys(handlers)
          if (!ids.length) return Promise.resolve({ ok: false, results: [] })
          var limit = timeoutMs || VRAM_RELEASE_TIMEOUT_MS
          var tasks = ids.map(function (id) {
            var fn = handlers[id]
            return new Promise(function (resolve) {
              var settled = false
              var timer = setTimeout(function () {
                if (settled) return
                settled = true
                resolve({ id: id, ok: false, message: '', error: '释放超时' })
              }, limit)
              Promise.resolve()
                .then(function () { return fn() })
                .then(function (value) {
                  var ok = value === true || (value && value.ok === true)
                  var message = value && typeof value === 'object' && typeof value.message === 'string' ? value.message : ''
                  return { id: id, ok: ok, message: message }
                }, function (error) {
                  return { id: id, ok: false, message: '', error: String((error && error.message) || error || '释放失败') }
                })
                .then(function (result) {
                  if (settled) return
                  settled = true
                  clearTimeout(timer)
                  resolve(result)
                })
            })
          })
          return Promise.all(tasks).then(function (results) {
            return {
              ok: results.length > 0 && results.every(function (item) { return item.ok }),
              results: results
            }
          })
        }
      }
      window[VRAM_BUS_KEY] = bus
      return bus
    }

    /** 卸载本地语言模型（供共享总线与头部按钮调用）。 */
    function releaseLocalLlm() {
      return fetchJson(API + '/unload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      }).then(function (res) {
        var body = res.body || {}
        var message = res.ok
          ? ''
          : String((body.error && body.error.message) || body.error || ('HTTP ' + res.status))
        return { ok: Boolean(res.ok), message: message }
      })
    }

    function LegacyButton(props) {
      return h(
        'button',
        {
          type: 'button',
          disabled: props.disabled,
          onClick: props.onClick,
          style: {
            padding: '5px 14px',
            borderRadius: 8,
            border: '1px solid ' + (props.danger ? 'rgba(220,38,38,0.35)' : 'rgba(120,130,150,0.35)'),
            background: props.danger
              ? 'rgba(220,38,38,0.08)'
              : props.muted
                ? 'rgba(120,130,150,0.14)'
                : 'transparent',
            color: props.danger
              ? '#dc2626'
              : props.muted
                ? 'var(--dsh-text-secondary, #6b7280)'
                : 'var(--dsh-text-primary, #111827)',
            cursor: props.disabled ? 'not-allowed' : 'pointer',
            opacity: props.disabled ? 0.5 : 1,
            fontSize: 13
          }
        },
        props.children
      )
    }


    /**
     * API 复核设置：开关 + 复核模型选择。
     * 只列远端模型（local 不出现），每次打开都重新拉一次列表——模型列表会变。
     */
    function ReviewCard() {
      var [models, setModels] = useState([])
      var [draft, setDraft] = useState({ auto: false, provider: '', model: '' })
      var [saved, setSaved] = useState({ auto: false, provider: '', model: '' })
      var [busy, setBusy] = useState('')
      var [msg, setMsg] = useState('')
      var [error, setError] = useState('')

      var load = useCallback(function () {
        return Promise.all([fetchJson(API + '/review/models'), fetchJson(API + '/state')])
          .then(function (results) {
            var list = (results[0].body && results[0].body.models) || []
            setModels(list)
            var review = (results[1].body && results[1].body.config && results[1].body.config.review) || {}
            var current = {
              auto: !!review.auto,
              provider: review.provider || '',
              model: review.model || ''
            }
            setSaved(current)
            setDraft(current)
            setError('')
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
      }, [])

      useEffect(function () {
        load()
      }, [load])

      var save = function () {
        setBusy('save')
        setMsg('')
        setError('')
        fetchJson(API + '/review/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(draft)
        })
          .then(function (res) {
            if (!res.ok) throw new Error((res.body && res.body.error) || 'HTTP ' + res.status)
            setSaved(draft)
            setMsg(draft.provider && draft.model ? '已保存：' + draft.provider + ' / ' + draft.model : '已保存：未选择复核模型（只保留手动复核）')
            return load()
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
          .finally(function () {
            setBusy('')
          })
      }

      var providers = []
      models.forEach(function (item) {
        if (providers.indexOf(item.provider) < 0) providers.push(item.provider)
      })
      var providerModels = models.filter(function (item) {
        return item.provider === draft.provider
      })
      var selected = draft.provider + '/' + draft.model
      var savedText = saved.provider && saved.model ? saved.provider + ' / ' + saved.model : '未选择'

      var providerOptions = [{ id: '', name: '选择 provider' }].concat(providers.map(function (provider) {
        return { id: provider, name: provider }
      }))
      var modelOptions = [{ id: '', name: '选择模型' }].concat(providerModels.map(function (item) {
        return { id: item.id, name: item.name || item.id }
      }))

      return h(
        'div',
        null,
        h(SectionHead, {
          title: 'API 复核（可选）',
          aside: '当前生效：' + savedText + '；自动复核：' + (saved.auto ? '开' : '关')
        }),
        h(
          Notice,
          { tone: 'info' },
          '打开后，本地模型每答完一条就自动把「问题 + 整段回答」发给远端大模型审校，返回问题清单与修正版答案。关掉时也可以点回答下方的「复核」按钮，按需送审一次。local 模型不会出现在这里（自己复核自己没有意义）。'
        ),
        h(
          Panel,
          null,
          h(Row, {
            name: '本地模型答完自动送 API 复核',
            description: draft.auto ? '每条回答会多等一次远端调用' : '只在点按钮时送审',
            control: h(SegmentedActions, {
              label: '自动复核',
              options: [{ id: 'off', label: '关' }, { id: 'on', label: '开' }],
              value: draft.auto ? 'on' : 'off',
              onChange: function (id) {
                setDraft(Object.assign({}, draft, { auto: id === 'on' }))
              }
            })
          }),
          h(Row, {
            name: '复核服务商',
            description: '选择只列出远端 provider 的模型；本地 local 永远不在列表里。',
            control: h(SelectMenu, {
              label: '复核服务商',
              value: draft.provider,
              options: providerOptions,
              onChange: function (provider) {
                var first = models.filter(function (item) { return item.provider === provider })[0]
                setDraft(Object.assign({}, draft, { provider: provider, model: first ? first.id : '' }))
              }
            })
          }),
          h(Row, {
            name: '复核模型',
            control: h(SelectMenu, {
              label: '复核模型',
              value: draft.model,
              options: modelOptions,
              onChange: function (model) {
                setDraft(Object.assign({}, draft, { model: model }))
              }
            }),
            hint: '已选模型：' + (selected === '/' ? '无' : selected)
          }),
          h(Row, {
            name: '保存设置',
            description: '保存后生效；重新拉列表会放弃未保存的修改。',
            control: h(
              'div',
              { className: 'spu-actions' },
              h(Button, { variant: 'primary', disabled: !!busy, onClick: save }, busy ? '保存中…' : '保存'),
              h(
                Button,
                {
                  onClick: function () {
                    setDraft(saved)
                    load()
                  }
                },
                '重新拉模型列表'
              )
            )
          })
        ),
        msg ? h(Notice, { tone: 'success' }, msg) : null,
        error ? h(Notice, { tone: 'error' }, error) : null
      )
    }

    function Section() {
      var [state, setState] = useState(null)
      var [error, setError] = useState('')
      var [busy, setBusy] = useState('')
      var [note, setNote] = useState('')
      var [installBusy, setInstallBusy] = useState('')
      // 失败提示词弹层：{ title, text }；promptedRef 防同一失败任务每 4 秒重开
      var [prompt, setPrompt] = useState(null)
      var [copied, setCopied] = useState('')
      var promptedRef = useRef('')

      var refresh = useCallback(function () {
        return fetchJson(API + '/state')
          .then(function (res) {
            if (!res.ok) throw new Error(res.body && res.body.error ? String(res.body.error) : 'HTTP ' + res.status)
            setState(res.body)
            setError('')
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
      }, [])

      useEffect(
        function () {
          var alive = true
          var tick = function () {
            if (alive) refresh()
          }
          tick()
          var timer = setInterval(tick, 4000)
          return function () {
            alive = false
            clearInterval(timer)
          }
        },
        [refresh]
      )

      var act = function (kind) {
        setBusy(kind)
        setNote('')
        fetchJson(API + '/' + kind, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          .then(function (res) {
            if (!res.ok) throw new Error((res.body && (res.body.error && res.body.error.message || res.body.error)) || 'HTTP ' + res.status)
            setNote(kind === 'unload' ? '已卸载，显存已释放。' : '已加载。')
            return refresh()
          })
          .catch(function (err) {
            setNote('失败：' + String((err && err.message) || err))
          })
          .finally(function () {
            setBusy('')
          })
      }

      var status = (state && state.server) || {}
      var gpu = (state && state.gpu) || {}
      var cfg = (state && state.config) || {}
      var decision = (state && state.decision) || null
      var downloads = (state && state.downloads) || []
      var loaded = !!status.modelId

      var models = (cfg.models || []).filter(function (model) {
        return model && model.id
      })
      var candidates = (state && state.candidates) || []

      /** 找某个候选的下载任务（同一候选可能重试多次，取最新）。 */
      var taskFor = function (candidateId) {
        var matched = (downloads || []).filter(function (task) {
          return task && task.id === candidateId
        })
        if (!matched.length) return null
        return matched.sort(function (a, b) {
          return (b.createdAt || 0) - (a.createdAt || 0)
        })[0]
      }

      var openPrompt = function (candidate, lastError) {
        if (!candidate) return
        var text = String(candidate.installPrompt || '')
        if (lastError) text += '\n\n上次失败原因：' + lastError
        setPrompt({ title: candidate.name, text: text })
        setCopied('')
      }

      var install = function (candidate) {
        if (!candidate || installBusy) return
        setInstallBusy(candidate.id)
        fetchJson(API + '/candidates/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ candidateId: candidate.id })
        })
          .then(function (res) {
            var body = res.body || {}
            if (!res.ok) throw new Error((body.error && (body.error.message || body.error)) || 'HTTP ' + res.status)
            return refresh()
          })
          .catch(function (err) {
            var message = String((err && err.message) || err)
            openPrompt(candidate, message)
          })
          .finally(function () {
            setInstallBusy('')
          })
      }

      // 后台下载失败时自动弹出提示词（同一任务只弹一次）
      useEffect(
        function () {
          if (!state) return
          var failed = (downloads || []).find(function (task) {
            if (!task || task.state !== 'error') return false
            return !(downloads || []).some(function (other) {
              return other && other.id === task.id && (other.createdAt || 0) > (task.createdAt || 0)
            })
          })
          if (!failed) return
          if (promptedRef.current === failed.taskId) return
          var candidate = candidates.find(function (item) {
            return item.id === failed.id
          })
          if (!candidate) return
          promptedRef.current = failed.taskId
          openPrompt(candidate, failed.error || '')
        },
        [state]
      )

      var copyPrompt = function () {
        var text = (prompt && prompt.text) || ''
        var done = function (ok) {
          setCopied(ok ? '已复制，去会话里粘贴即可。' : '复制失败，请手动全选文本框内容。')
        }
        try {
          if (window.navigator && window.navigator.clipboard && window.navigator.clipboard.writeText) {
            window.navigator.clipboard.writeText(text).then(function () { done(true) }).catch(function () { done(false) })
            return
          }
        } catch {
          /* fall through */
        }
        try {
          var area = document.createElement('textarea')
          area.value = text
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          var ok = document.execCommand('copy')
          document.body.removeChild(area)
          done(ok)
        } catch {
          done(false)
        }
      }

      var statusLabels = [loaded ? '已加载' : '未加载']
      if (status.status === 'loading') statusLabels.push('加载中')
      if (state && state.drawing) statusLabels.push('绘画让路中')

      var gpuRows = []
      if (gpu.available) {
        gpuRows.push(h(Row, { key: 'vram', name: '显存', control: fmtMb(gpu.usedMb) + ' / ' + fmtMb(gpu.totalMb) + '（空闲 ' + fmtMb(gpu.freeMb) + '）' }))
        gpuRows.push(h(Row, { key: 'util', name: '利用率', control: String(gpu.util) + '%' }))
        if (gpu.topProcesses && gpu.topProcesses.length) {
          gpuRows.push(h(Row, { key: 'processes', name: '占用进程', control: gpu.topProcesses.map(function (p) { return p.label }).join('、') }))
        }
      } else {
        gpuRows.push(h(Row, {
          key: 'gpu-error',
          leading: h(StatusDot, { tone: 'error', label: '显卡不可用' }),
          name: '显卡信息',
          description: '读不到显卡信息：' + String(gpu.error || '未知原因')
        }))
      }
      if (decision) {
        gpuRows.push(h(Row, {
          key: 'decision',
          name: '最近判定',
          control: decision.error
            ? '不加载（' + String(decision.error.message || decision.error) + '）'
            : '使用 ' + String(decision.modelId || '')
        }))
      }

      return h(
        PageFrame,
        null,
        h(PageHeader, {
          title: '本地推理服务',
          lede: 'provider local，由本机 llama.cpp 提供，不联网。broker 端口 ' + String(cfg.brokerPort || '—') + '；没有默认模型——装哪个、用哪个都由你决定，显存不够时直接报错而不换模型，空闲自动卸载，绘画时主动让路。',
          mark: h('img', { src: UI_ASSET + 'logo-emblem', alt: '' }),
          markLabel: '本地语言模型'
        }),

        h(SectionHead, { title: '运行状态', aside: statusLabels.join(' · ') }),
        h(
          Panel,
          null,
          h(Row, {
            leading: h(StatusDot, { tone: loaded ? 'ok' : 'muted', label: loaded ? '已加载' : '未加载' }),
            name: '当前模型',
            control: loaded ? status.modelId : '未加载（下次发消息自动加载）'
          }),
          h(Row, { name: '进程', control: status.pid ? 'PID ' + status.pid : '—' }),
          h(Row, { name: '上次加载耗时', control: status.loadMs ? fmtSec(status.loadMs) : '—' }),
          h(Row, { name: '空闲自动卸载', control: state && state.idleMs ? fmtSec(state.idleMs) + '后' : '—' }),
          h(Row, { name: '并发槽位', control: (state ? state.active : 0) + ' 活动 / ' + (state ? state.queued : 0) + ' 排队（单模型并行）' }),
          h(Row, {
            name: '本次上下文',
            control: state && state.budget && state.budget.ctxSlot
              ? state.budget.ctxSlot + ' / 槽（总 ' + state.budget.ctxTotal + '）'
              : '未加载'
          }),
          h(Row, {
            name: '模型服务操作',
            description: '手动加载/卸载本地模型，或立即刷新状态。',
            control: h(
              'div',
              { className: 'spu-actions' },
              h(Button, {
                disabled: !loaded || busy === 'unload',
                title: loaded ? '释放当前本地模型占用的显存' : '当前没有已加载的模型',
                onClick: function () { act('unload') }
              }, busy === 'unload' ? '卸载中…' : '立即卸载（释放显存）'),
              h(Button, {
                disabled: loaded || busy === 'load',
                title: loaded ? '本地模型已在运行' : '加载已配置的本地模型',
                onClick: function () { act('load') }
              }, busy === 'load' ? '加载中…' : '立即加载'),
              h(Button, { onClick: function () { refresh() } }, '刷新')
            )
          })
        ),
        error ? h(Notice, { tone: 'error' }, '读取状态失败：' + error) : null,
        note ? h(Notice, { tone: note.indexOf('失败') === 0 ? 'error' : 'success' }, note) : null,

        h(SectionHead, {
          title: '模型候选列表',
          aside: candidates.length ? '共 ' + candidates.length + ' 个' : undefined
        }),
        h(
          Notice,
          { tone: 'info' },
          '每行是一组「权重 + 显存档 + 总上下文」的固定组合，点安装后自动下载并注册，不用再手填预算。下载先走 Hugging Face 官方源，失败自动切 hf-mirror；两边都失败会在这里显示安装提示词，复制给会话里的智能体即可继续。'
        ),
        candidates.length === 0
          ? h(Panel, { padded: true }, h(EmptyState, { title: '还没有候选', description: '插件版本可能过旧' }))
          : h(
              Panel,
              null,
              candidates.map(function (candidate) {
                var task = taskFor(candidate.id)
                var running = task && (task.state === 'queued' || task.state === 'downloading')
                var failed = task && task.state === 'error'
                var installed = candidate.installed === true
                var statusText = installed ? '已安装' : failed ? '安装失败' : running ? '下载中' : ''
                var meta = candidate.tier + ' 显存 · ' + candidate.ctxLabel + ' 总上下文 · 每槽 ' +
                  Math.round(candidate.ctx / candidate.parallel / 1024) + 'k · ' + candidate.quant +
                  (candidate.note ? ' · ' + candidate.note : '')
                var hint = running
                  ? '下载中 ' + (task.percent == null ? '0' : task.percent) + '%' +
                    (task.totalBytes ? '（' + fmtMb(task.receivedBytes / 1048576) + ' / ' + fmtMb(task.totalBytes / 1048576) + '）' : '')
                  : failed
                    ? String(task.error || '安装失败')
                    : null
                return h(Row, {
                  key: candidate.id,
                  leading: h(StatusDot, {
                    tone: installed ? 'ok' : failed ? 'error' : 'muted',
                    label: statusText || '未安装'
                  }),
                  name: candidate.name,
                  description: meta + (statusText ? ' · ' + statusText : ''),
                  control: h(
                    'div',
                    { className: 'spu-actions' },
                    installed
                      ? h(Button, { disabled: true }, '已安装')
                      : running
                        ? h(Button, { disabled: true }, '下载中…')
                        : h(Button, {
                            disabled: installBusy === candidate.id,
                            onClick: function () { install(candidate) }
                          }, installBusy === candidate.id ? '提交中…' : failed ? '重试安装' : '安装'),
                    failed
                      ? h(Button, { onClick: function () { openPrompt(candidate, task.error || '') } }, '安装提示')
                      : null
                  ),
                  hint: hint || undefined,
                  hintTone: hint ? (running ? undefined : 'error') : undefined
                })
              })
            ),

        prompt
          ? [
              h(SectionHead, {
                key: 'prompt-head',
                title: '安装提示词 · ' + prompt.title
              }),
              h(
                Panel,
                { key: 'prompt-panel', padded: true },
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  h(
                    'div',
                    {
                      style: {
                        fontSize: 12,
                        color: 'var(--dsw-alias-label-secondary, #6b7280)',
                        lineHeight: 1.6
                      }
                    },
                    '自动下载（官方源 + 镜像）都失败了。复制下面这段，粘贴到会话里交给智能体继续安装。'
                  ),
                  h('textarea', {
                    readOnly: true,
                    value: prompt.text,
                    rows: 10,
                    'aria-label': '安装提示词：' + prompt.title,
                    style: {
                      width: '100%',
                      boxSizing: 'border-box',
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      fontSize: 12,
                      lineHeight: 1.55,
                      padding: 10,
                      borderRadius: 8,
                      border: '1px solid var(--dsw-alias-border-l2, rgba(120,130,150,0.35))',
                      background: 'var(--dsw-alias-fill-subtle, rgba(120,130,150,0.06))',
                      color: 'inherit',
                      resize: 'vertical'
                    }
                  }),
                  h(
                    'div',
                    { className: 'spu-actions' },
                    h(Button, { onClick: copyPrompt }, '复制提示词'),
                    h(Button, { onClick: function () { setPrompt(null) } }, '关闭')
                  ),
                  copied ? h(Notice, { tone: copied.indexOf('失败') >= 0 ? 'error' : 'success' }, copied) : null
                )
              )
            ]
          : null,

        h(SectionHead, { title: '显卡' }),
        h(Panel, null, gpuRows),

        downloads.length
          ? [
              h(SectionHead, {
                key: 'downloads-head',
                title: '模型下载（由助手发起）',
                aside: '共 ' + downloads.length + ' 个'
              }),
              h(Panel, { key: 'downloads-panel' }, downloads.map(function (task) {
                var percent = task.percent == null ? 0 : task.percent
                var tone = task.state === 'done' ? 'ok' : task.state === 'error' ? 'error' : 'muted'
                var meta = String(task.state) +
                  (task.percent == null ? '' : ' · ' + percent + '%') +
                  ' · ' + fmtMb(task.receivedBytes / 1048576) +
                  (task.totalBytes ? ' / ' + fmtMb(task.totalBytes / 1048576) : '')
                return h(Row, {
                  key: task.taskId,
                  leading: h(StatusDot, { tone: tone, label: String(task.state) }),
                  name: task.id,
                  description: meta,
                  hint: task.error ? String(task.error) : undefined,
                  hintTone: task.error ? 'error' : undefined
                })
              })),
              h(Notice, {
                key: 'downloads-note',
                tone: 'info'
              }, '下载由助手通过 local_llm_register_model 发起（支持 hf-mirror 链接与断点续传），设置页不提供注册输入框。')
            ]
          : null,

        h(ReviewCard),

        h(
          Fold,
          { title: '说明：模型与显存规则' },
          h('p', null, '模型越大，空闲保留时间越长（小模型快速上下装，大模型留更久保证连续任务）。检测到本地绘画任务时，若显存不够 ComfyUI 使用会先卸载语言模型，画完立刻装回；仅调用远程绘图时不卸载。所有判断均由固定规则完成（nvidia-smi + 阈值），不经过大模型。')
        )
      )
    }
    /**
     * 会话头部按钮的胶囊样式：与同槽位（conversation.session.header.actions）
     * 里「子智能体」「文件夹」两个按钮保持同一套几何与配色 —— 高度 28、左右 10 内距、
     * 999px 全圆角、border-l2 细描边、label-secondary 字色，悬停时换成 label-primary
     * 并铺 interactive-bg-hover 底。这些伪类内联样式表达不了，所以走一次性的 <style>。
     */
    var HEADER_BUTTON_CSS = [
      '.dll-header-btn{appearance:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;',
      'border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.28));background:var(--dsw-alias-fill-subtle,transparent);',
      'color:var(--dsw-alias-label-secondary,inherit);border-radius:999px;font:inherit;font-size:12px;font-weight:500;',
      'line-height:18px;white-space:nowrap;cursor:pointer}',
      '.dll-header-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));',
      'color:var(--dsw-alias-label-primary,inherit)}',
      '.dll-header-btn:disabled{opacity:.5;cursor:default}'
    ].join('')

    function mountHeaderButtonStyle() {
      if (typeof document === 'undefined' || !document.head) return null
      var existing = document.getElementById('dsh-local-llm-header-css')
      if (existing) return existing
      var style = document.createElement('style')
      style.id = 'dsh-local-llm-header-css'
      style.textContent = HEADER_BUTTON_CSS
      document.head.appendChild(style)
      return style
    }

    /**
     * DS Bot 重构输入框后的适配样式。
     *
     * 注意 ds-bot 还会把 `data-bt-composer` 同步到常规 DSH 的 `[data-composer-card]`
     * 上（Bot 模式与常规/Agent 模式共用同一张输入框卡片），所以单靠该属性无法区分模式。
     * 这里再限定为卡片内含有 ds-bot 仅在 Bot 模式注入的控件（.bt-plus / .bt-voice / .bt-mic），
     * 常规模式及 Bot 外壳里的普通会话（plain）都没有这些控件，因此不会命中任何一条规则。
     * DS Bot 里开关排在尾部控制行最前（麦克风/语音按钮左侧），改成 28px 圆形图标按钮。
     */
    var DSBOT_COMPOSER_CSS = [
      '[data-bt-composer] .dll-toggle{order:-1;margin-right:0!important;gap:0!important;position:relative}',
      '[data-bt-composer] .dll-toggle .dll-toggle-label{display:none!important}',
      '[data-bt-composer] .dll-toggle .dll-toggle-button{',
      'display:inline-flex!important;align-items:center!important;justify-content:center!important;',
      'width:28px!important;height:28px!important;padding:0!important;flex:0 0 auto;border:0!important;',
      'border-radius:50%!important;background:color-mix(in srgb,var(--bt-ink,#111827) 5%,transparent)!important;',
      'box-shadow:inset 0 0 0 .5px var(--bt-line,rgba(127,127,127,.25))!important;',
      'color:var(--bt-ink-2,#6b7280)!important;cursor:pointer;',
      'transition:background-color .15s ease,color .15s ease,transform .15s ease,opacity .15s ease!important}',
      '[data-bt-composer] .dll-toggle .dll-toggle-button:hover:not(:disabled){',
      'background:color-mix(in srgb,var(--bt-ink,#111827) 10%,transparent)!important;color:var(--bt-ink,#111827)!important}',
      '[data-bt-composer] .dll-toggle .dll-toggle-button:active:not(:disabled){transform:scale(.95)}',
      '[data-bt-composer] .dll-toggle .dll-toggle-button:focus-visible{',
      'outline:2px solid color-mix(in srgb,var(--bt-ink,#111827) 40%,transparent);outline-offset:2px}',
      '[data-bt-composer] .dll-toggle .dll-toggle-button:disabled{cursor:not-allowed!important}',
      '[data-bt-composer] .dll-toggle .dll-toggle-icon{display:inline-flex!important}',
      '[data-bt-composer] .dll-toggle .dll-toggle-knob{display:none!important}',
      '[data-bt-composer] .dll-toggle[data-state="running"] .dll-toggle-button{',
      'background:color-mix(in srgb,#22c55e 16%,transparent)!important;color:#16a34a!important;',
      'box-shadow:inset 0 0 0 .5px color-mix(in srgb,#16a34a 45%,transparent)!important}',
      '[data-bt-composer] .dll-toggle[data-state="running"] .dll-toggle-button::after{',
      'content:"";position:absolute;top:3px;right:3px;width:6px;height:6px;border-radius:50%;background:#22c55e}',
      '[data-bt-composer] .dll-toggle[data-state="error"] .dll-toggle-button{',
      'background:color-mix(in srgb,#dc2626 12%,transparent)!important;color:#dc2626!important;',
      'box-shadow:inset 0 0 0 .5px color-mix(in srgb,#dc2626 40%,transparent)!important}',
      '[data-bt-composer] .dll-toggle[data-state="busy"] .dll-toggle-button{opacity:.6;cursor:progress!important}',
      '[data-bt-composer] .dll-toggle .dll-toggle-error{',
      'display:block!important;position:absolute;right:0;bottom:calc(100% + 10px);z-index:110;',
      'width:max-content;max-width:min(280px,calc(100vw - 24px));padding:8px 10px;',
      'border:1px solid var(--bt-line-2,rgba(120,130,150,.3));border-radius:10px;',
      'background:var(--bt-card,#fff);color:var(--bt-ink,#111827);box-shadow:0 12px 32px rgba(0,0,0,.22);',
      'font-size:12px;font-weight:400;line-height:1.5;text-align:left;white-space:normal;cursor:pointer}',
      '[data-bt-composer] .dll-picker{',
      'background:var(--bt-card,#fff)!important;color:var(--bt-ink,#111827)!important;',
      'border-color:var(--bt-line-2,rgba(120,130,150,.3))!important;border-radius:12px!important;',
      'box-shadow:0 12px 32px rgba(0,0,0,.22)!important;z-index:120!important;max-width:calc(100vw - 24px)!important}',
      '[data-bt-composer] .dll-picker .dll-picker-title{color:var(--bt-ink-2,#6b7280)!important}',
      '[data-bt-composer] .dll-picker .dll-picker-option:hover{background:var(--bt-hover,rgba(127,127,127,.12))!important}',
      '[data-bt-composer] .dll-picker .dll-picker-meta{color:var(--bt-ink-2,#6b7280)!important}',
      '[data-bt-composer] .dll-picker .dll-picker-cancel{color:var(--bt-ink-2,#6b7280)!important}',
      '[data-bt-composer] .dll-picker .dll-picker-cancel:hover{',
      'background:var(--bt-hover,rgba(127,127,127,.12))!important;color:var(--bt-ink,#111827)!important}'
    ].join('').replace(/\[data-bt-composer\]/g, '[data-bt-composer]:has(.bt-plus,.bt-voice,.bt-mic)')

    function mountComposerStyle() {
      if (typeof document === 'undefined' || !document.head) return null
      var existing = document.getElementById('dsh-local-llm-composer-css')
      if (existing) return existing
      var style = document.createElement('style')
      style.id = 'dsh-local-llm-composer-css'
      style.textContent = DSBOT_COMPOSER_CSS
      document.head.appendChild(style)
      return style
    }

    function HeaderAction() {
      var [busy, setBusy] = useState(false)
      var [msg, setMsg] = useState('')
      var [detail, setDetail] = useState('')
      var unload = function () {
        setBusy(true)
        setMsg('')
        setDetail('')
        var bus = getVramBus()
        var task = bus ? bus.release() : releaseLocalLlm().then(function (own) {
          return { ok: own.ok, results: [{ id: 'local-llm', ok: own.ok, message: own.message }] }
        })
        task
          .then(function (agg) {
            if (agg.ok) {
              setMsg('已卸载')
              setDetail(agg.results.map(function (item) { return item.message }).filter(Boolean).join('；'))
              return
            }
            var own = null
            var failure = ''
            for (var i = 0; i < agg.results.length; i++) {
              var item = agg.results[i]
              if (item.id === 'local-llm') own = item
              if (!item.ok && !failure) failure = item.error || item.message || ''
            }
            if (own && own.ok) {
              setMsg('部分失败')
              setDetail('已卸载本地语言模型；部分显存释放失败：' + (failure || '未知错误'))
            } else {
              setMsg('未卸载')
              setDetail(failure ? '释放失败：' + failure : '')
            }
          })
          .catch(function () {
            setMsg('失败')
          })
          .then(function () {
            setBusy(false)
            setTimeout(function () { setMsg('') }, 2500)
          })
      }
      return h(
        'button',
        {
          type: 'button',
          className: 'dll-header-btn',
          title: detail || '卸载本地语言模型与图像/视频模型，释放显存',
          disabled: busy,
          onClick: unload
        },
        msg || (busy ? '卸载中…' : '释放显存')
      )
    }


    /**
     * 回答下方的「复核」按钮：把这条回答发给远端大模型审校。
     * 槽位 `conversation.chat.assistant-actions` 的节点会渲染在「在新对话中分支」左侧，
     * 这里用 CSS order=1 把它排到 branch 之后（即用户要求的「在分支图标右侧」）。
     */
    function ReviewAction(props) {
      var [busy, setBusy] = useState(false)
      var [result, setResult] = useState(null)
      var [error, setError] = useState('')

      var run = function () {
        if (busy) return
        setBusy(true)
        setError('')
        setResult(null)
        fetchJson(API + '/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: props.sessionId, messageId: props.messageId })
        })
          .then(function (res) {
            if (!res.ok) {
              var body = res.body || {}
              throw new Error(body.message || body.error || 'HTTP ' + res.status)
            }
            setResult((res.body && res.body.result) || null)
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
          .finally(function () {
            setBusy(false)
          })
      }

      var overlay = null
      if (result || error) {
        var verdict = result ? result.label || result.verdict : '复核失败'
        var lines = []
        if (result) {
          lines.push('结论：' + verdict + '（' + result.provider + '/' + result.model + '，' + result.ms + 'ms）')
          if (result.issues && result.issues.length) {
            lines.push('')
            lines.push('问题：')
            result.issues.forEach(function (issue) {
              lines.push('- ' + issue)
            })
          }
          if (result.corrected) {
            lines.push('')
            lines.push('修正后：')
            lines.push(result.corrected)
          }
          if (!result.issues || !result.issues.length) {
            if (!result.corrected) lines.push('')
            if (!result.corrected) lines.push('没有发现需要修改的地方。')
          }
        } else {
          lines.push(error)
        }
        overlay = h(
          'div',
          {
            onClick: function () { setResult(null); setError('') },
            style: {
              position: 'fixed',
              inset: 0,
              background: 'rgba(15,23,42,0.45)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 24
            }
          },
          h(
            'div',
            {
              onClick: function (event) { event.stopPropagation() },
              style: {
                width: '100%',
                maxWidth: 720,
                maxHeight: '78vh',
                overflow: 'auto',
                background: 'var(--dsh-bg-elevated, #fff)',
                color: 'var(--dsh-text-primary, #111827)',
                borderRadius: 14,
                padding: 18,
                boxShadow: '0 24px 64px rgba(15,23,42,0.28)',
                border: '1px solid rgba(120,130,150,0.25)'
              }
            },
            h('div', { style: { fontWeight: 600, marginBottom: 10, fontSize: 15 } }, 'API 复核 · ' + verdict),
            h(
              'pre',
              {
                style: {
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontFamily: 'inherit',
                  fontSize: 13,
                  lineHeight: 1.7,
                  margin: 0
                }
              },
              lines.join('\n')
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14 } },
              h(LegacyButton, { onClick: function () { setResult(null); setError('') } }, '关闭')
            )
          )
        )
      }

      return h(
        'span',
        { style: { order: 1, display: 'inline-flex', alignItems: 'center' } },
        h(
          'button',
          {
            type: 'button',
            title: '把这条回答发给 API 大模型复核（不改动原回答）',
            'aria-label': 'API 复核',
            disabled: busy,
            onClick: run,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              marginLeft: 4,
              borderRadius: 8,
              border: '1px solid rgba(120,130,150,0.35)',
              background: 'transparent',
              color: 'var(--dsh-text-secondary, #6b7280)',
              cursor: busy ? 'wait' : 'pointer',
              fontSize: 11
            }
          },
          busy ? '复核中…' : '复核'
        ),
        overlay
      )
    }

    /**
     * 输入框里的「本地模型」左右滑动开关。
     *
     * 优先占用 `conversation.input.activity`：它就在模型选择器与发送按钮之间，
     * 也就是用户要的「模型选择旁边」。若该单占位已被语音输入等插件占用，
     * 退回 `conversation.composer.dock`（文本框底部）。
     *
     * 开关只做一件事：告诉宿主启动/关闭 llama-server；启动成功后宿主会发
     * `llm/models-updated`，local 模型才出现在模型列表里。关闭时列表里不出现。
     */
    function LocalServiceToggle(props) {
      var [service, setService] = useState({ running: false, status: 'loading', modelId: null, port: null })
      var [busy, setBusy] = useState(false)
      var [error, setError] = useState('')
      var [alert, setAlert] = useState('')
      // 已安装多个模型时，点开开关先弹出小列表让用户挑一个（没有默认模型）。
      var [picker, setPicker] = useState(null)

      var load = useCallback(function () {
        fetchJson(API + '/service/state')
          .then(function (res) {
            if (res.ok && res.body && res.body.service) {
              setService(res.body.service)
              setError('')
            } else if (res.body && res.body.error) {
              setError(res.body.error.message || '读取服务状态失败')
            }
          })
          .catch(function (err) {
            setError(String((err && err.message) || err))
          })
      }, [])

      useEffect(function () {
        load()
        var timer = setInterval(load, 2500)
        return function () {
          clearInterval(timer)
        }
      }, [load])

      var running = service.running === true
      var label = error
        ? '本地模型启动失败'
        : busy
          ? running
            ? '本地模型停止中'
            : '本地模型启动中'
          : running
            ? '本地模型已启动'
            : service.status === 'starting'
              ? '本地模型启动中'
              : '本地模型未启动'
      var color = error ? '#dc2626' : running ? '#16a34a' : 'var(--dsh-text-secondary, #6b7280)'
      var bubble = alert || error
      var state = bubble ? 'error' : busy || service.status === 'starting' ? 'busy' : running ? 'running' : 'stopped'

      /** 动作失败时同时记到 error（原标签/提示）与 alert（DS Bot 图标上方的错误气泡）。 */
      function fail(message) {
        setError(message)
        setAlert(message)
      }

      /** 启动指定模型（没有 modelId 时由插件按「唯一已安装模型」决定，否则报错要选）。 */
      function start(modelId) {
        if (busy) return
        setBusy(true)
        setError('')
        setAlert('')
        setPicker(null)
        fetchJson(API + '/service/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(modelId ? { model: modelId } : {})
        })
          .then(function (res) {
            if (!res.ok) {
              var body = res.body || {}
              var detail = (body.error && body.error.message) || body.message || '启动失败'
              fail(detail)
              // 插件说「请选择模型」时把清单直接摆出来，不用用户再去设置页翻
              if (body.error && body.error.models && body.error.models.length) setPicker(body.error.models)
              if (body.service) setService(body.service)
              return
            }
            if (res.body && res.body.service) setService(res.body.service)
            else load()
          })
          .catch(function (err) {
            fail(String((err && err.message) || err))
          })
          .then(function () {
            setBusy(false)
          })
      }

      function stop() {
        if (busy) return
        setBusy(true)
        setError('')
        setAlert('')
        setPicker(null)
        fetchJson(API + '/service/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        })
          .then(function (res) {
            if (!res.ok) {
              var message =
                (res.body && res.body.error && res.body.error.message) ||
                (res.body && res.body.message) ||
                '关闭失败'
              fail(message)
              if (res.body && res.body.service) setService(res.body.service)
              return
            }
            if (res.body && res.body.service) setService(res.body.service)
            else load()
          })
          .catch(function (err) {
            fail(String((err && err.message) || err))
          })
          .then(function () {
            setBusy(false)
          })
      }

      /**
       * 打开开关：先读已安装模型列表。
       * 0 个 → 提示去安装；1 个 → 直接加载；多个 → 弹出列表让用户选。
       */
      function toggle() {
        if (busy || props.locked) return
        if (running) return stop()
        setBusy(true)
        setError('')
        setAlert('')
        fetchJson(API + '/models')
          .then(function (res) {
            var list = (res.ok && res.body && res.body.models) || []
            var installed = list.filter(function (model) {
              return model && model.id && model.exists !== false
            })
            if (!installed.length) {
              fail('还没有安装本地模型：设置 → 本地语言模型 → 模型候选列表，装一个再打开开关。')
              return
            }
            if (installed.length === 1) {
              start(installed[0].id)
              return
            }
            setPicker(installed)
          })
          .catch(function (err) {
            fail(String((err && err.message) || err))
          })
          .then(function () {
            setBusy(false)
          })
      }

      var pickerNode = picker && picker.length
        ? h(
            'div',
            {
              className: 'dll-picker',
              style: {
                position: 'absolute',
                bottom: '100%',
                right: 0,
                marginBottom: 8,
                minWidth: 230,
                padding: 6,
                whiteSpace: 'normal',
                textAlign: 'left',
                background: 'var(--dsh-bg-elevated, #fff)',
                color: 'var(--dsh-text-primary, #111827)',
                border: '1px solid rgba(120,130,150,0.3)',
                borderRadius: 10,
                boxShadow: '0 12px 32px rgba(15,23,42,0.22)',
                zIndex: 80
              }
            },
            h(
              'div',
              {
                className: 'dll-picker-title',
                style: { padding: '2px 8px 6px', fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' }
              },
              '选择要加载的本地模型'
            ),
            picker.map(function (model) {
              return h(
                'button',
                {
                  key: model.id,
                  type: 'button',
                  className: 'dll-picker-option',
                  onClick: function () {
                    start(model.id)
                  },
                  style: {
                    display: 'block',
                    width: '100%',
                    padding: '7px 8px',
                    border: 'none',
                    borderRadius: 8,
                    background: 'transparent',
                    color: 'inherit',
                    textAlign: 'left',
                    cursor: 'pointer',
                    fontSize: 12
                  }
                },
                h('div', { style: { fontWeight: 600 } }, model.name || model.id),
                h(
                  'div',
                  {
                    className: 'dll-picker-meta',
                    style: { fontSize: 11, color: 'var(--dsh-text-secondary, #6b7280)' }
                  },
                  model.id + (model.vramMb ? ' · 约 ' + fmtMb(model.vramMb) : '')
                )
              )
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'dll-picker-cancel',
                onClick: function () {
                  setPicker(null)
                },
                style: {
                  display: 'block',
                  width: '100%',
                  padding: '5px 8px',
                  marginTop: 2,
                  border: 'none',
                  borderRadius: 8,
                  background: 'transparent',
                  color: 'var(--dsh-text-secondary, #6b7280)',
                  textAlign: 'right',
                  cursor: 'pointer',
                  fontSize: 11
                }
              },
              '取消'
            )
          )
        : null

      return h(
        'span',
        {
          className: 'dll-toggle',
          'data-state': state,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            marginRight: 8,
            whiteSpace: 'nowrap',
            fontSize: 11,
            color: color,
            position: 'relative'
          },
          title: error
            ? error
            : running
              ? '本地模型服务已启动（' + (service.modelId || '已加载模型') + ' @ ' + (service.port || '?') + '）。关闭后 local 模型会从模型列表消失。'
              : '本地模型服务未启动。打开后 local 模型才会出现在模型选择器里；DSH 启动时不会自动拉起。'
        },
        h('span', { className: 'dll-toggle-label' }, label),
        h(
          'button',
          {
            type: 'button',
            className: 'dll-toggle-button',
            role: 'switch',
            'aria-checked': running,
            'aria-label':
              '本地模型服务开关：' +
              label +
              (running && service.modelId ? '（' + service.modelId + '）' : ''),
            disabled: busy || props.locked,
            onClick: toggle,
            style: {
              position: 'relative',
              width: 36,
              height: 20,
              padding: 0,
              border: 'none',
              borderRadius: 999,
              background: running ? 'rgba(34,197,94,0.28)' : 'rgba(120,130,150,0.25)',
              cursor: busy || props.locked ? 'not-allowed' : 'pointer',
              opacity: props.locked ? 0.5 : 1,
              transition: 'background 160ms ease',
              flex: '0 0 auto'
            }
          },
          h(
            'span',
            {
              className: 'dll-toggle-icon',
              'aria-hidden': 'true',
              style: {
                display: 'none',
                alignItems: 'center',
                justifyContent: 'center',
                width: '100%',
                height: '100%',
                lineHeight: 0
              }
            },
            h(
              'svg',
              {
                width: 16,
                height: 16,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.8,
                strokeLinecap: 'round',
                strokeLinejoin: 'round'
              },
              h('rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }),
              h('rect', { x: 9.5, y: 9.5, width: 5, height: 5, rx: 1 }),
              h('path', { d: 'M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4' })
            )
          ),
          h('span', {
            className: 'dll-toggle-knob',
            style: {
              position: 'absolute',
              top: 2,
              left: running ? 18 : 2,
              width: 16,
              height: 16,
              borderRadius: '50%',
              background: running ? '#22c55e' : '#9ca3af',
              boxShadow: '0 1px 2px rgba(0,0,0,0.25)',
              transition: 'left 160ms ease, background 160ms ease'
            }
          })
        ),
        pickerNode,
        bubble
          ? h(
              'div',
              {
                className: 'dll-toggle-error',
                role: 'alert',
                onClick: function () {
                  setAlert('')
                  setError('')
                },
                style: { display: 'none' }
              },
              bubble
            )
          : null
      )
    }

    var HEADER_SLOT = 'conversation.session.header.actions'
    var HEADER_BUTTON_ID = 'local-gpu-unload-ks'
    // 过渡期兼容：旧版本或旧复用插件仍可能注册旧 id，检测到它时同样不重复添加。
    // 等所有复用方都改用 local-gpu-unload-ks 后可以删除。
    var LEGACY_HEADER_BUTTON_IDS = ['local-llm-unload']
    var HEADER_BUTTON_ORDER = 60
    var HEADER_RECONCILE_MS = 2000

    /**
     * 幂等挂载会话头部的「释放显存」按钮。
     *
     * 本地显存有限，这个按钮可能被多个插件复用（例如本地绘画插件）。
     * 同一个 slot 里只允许存在一个可见的 local-gpu-unload-ks 按钮：
     * - 已经有其他插件挂上时不再注册，避免重复 UI；
     * - 通过 slot 变更订阅 + 低频轮询感知持有者被禁用/卸载，随后自动补挂。
     * 复用插件调用本函数（或在同一 slot 用同一 id 做同样检测）即可共同遵守该协议。
     */
    function mountVramReleaseButton(ctx) {
      var slots = ctx && ctx.slots
      if (!slots || typeof slots.inject !== 'function') return function () {}

      return slots.inject(HEADER_SLOT, function () {
        var active = true
        var registered = false
        var registering = false
        var warned = false
        var disposeRegistration = null
        var unsubscribe = null
        var timer = null

        function warnOnce(message, error) {
          if (warned) return
          warned = true
          if (typeof console !== 'undefined') console.warn(message, error)
        }

        function hasHeaderButton() {
          var list = []
          try {
            if (typeof slots.entriesOfSlot === 'function') {
              list = slots.entriesOfSlot(HEADER_SLOT) || []
            } else if (typeof slots.entries === 'function') {
              list = slots.entries(HEADER_SLOT) || []
            }
          } catch (error) {
            warnOnce('[local-llm] 检测头部按钮失败', error)
            return false
          }
          for (var i = 0; i < list.length; i++) {
            var entry = list[i]
            if (!entry || !entry.options) continue
            if (entry.options.id === HEADER_BUTTON_ID) return true
            for (var j = 0; j < LEGACY_HEADER_BUTTON_IDS.length; j++) {
              if (entry.options.id === LEGACY_HEADER_BUTTON_IDS[j]) return true
            }
          }
          return false
        }

        function reconcile() {
          if (!active || registering) return
          // 已有可见按钮（不论是谁挂的）就不重复添加。
          if (hasHeaderButton()) return
          // 自己已经注册过但当前不在胜出列表里，说明条目被渲染错误撤下；
          // 此时不在定时器里反复重挂同一个故障组件，避免崩溃循环。
          if (registered) return
          registering = true
          try {
            var dispose = slots.register(
              { name: HEADER_SLOT, id: HEADER_BUTTON_ID, order: HEADER_BUTTON_ORDER, locale: 'local-llm' },
              HeaderAction
            )
            registered = true
            disposeRegistration = typeof dispose === 'function' ? dispose : function () {}
          } catch (error) {
            registered = false
            disposeRegistration = null
            warnOnce('[local-llm] 注册头部按钮失败', error)
          } finally {
            registering = false
          }
        }

        function stop() {
          if (!active) return
          active = false
          if (unsubscribe) {
            try {
              unsubscribe()
            } catch (error) {
              warnOnce('[local-llm] 取消头部按钮监听失败', error)
            }
            unsubscribe = null
          }
          if (timer !== null && typeof clearInterval === 'function') {
            clearInterval(timer)
            timer = null
          }
          if (disposeRegistration) {
            try {
              disposeRegistration()
            } catch (error) {
              warnOnce('[local-llm] 移除头部按钮失败', error)
            }
            disposeRegistration = null
          }
          registered = false
        }

        // 实时检测：其他插件注册/禁用/卸载该按钮时立刻重新判断。
        if (typeof slots.subscribe === 'function') {
          try {
            var unsubscribeResult = slots.subscribe(HEADER_SLOT, reconcile)
            unsubscribe = typeof unsubscribeResult === 'function' ? unsubscribeResult : null
          } catch (error) {
            warnOnce('[local-llm] 订阅头部按钮变化失败', error)
          }
        }
        // 兜底检测：订阅通知漏掉或注册竞争失败时，最多 2 秒内恢复。
        if (typeof setInterval === 'function') {
          try {
            timer = setInterval(reconcile, HEADER_RECONCILE_MS)
          } catch (error) {
            warnOnce('[local-llm] 启动头部按钮检测失败', error)
            timer = null
          }
        }
        reconcile()
        return stop
      })
    }

    function apply(ctx) {
      var unmountSettingsUiStyle = mountSettingsPageUIStyle(
        typeof document !== 'undefined' ? document : null,
        UI_CSS_ID
      )
      if (unmountSettingsUiStyle && typeof ctx.effect === 'function') {
        ctx.effect(function () { return unmountSettingsUiStyle })
      }

      try {
        ctx.locale.register('local-llm', {
          zh: { settings: '本地语言模型' },
          en: { settings: 'Local LLM' }
        })
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[local-llm] 注册字典失败', error)
      }

      // 注册到跨插件释放显存总线：头部按钮（无论由谁渲染）都会触发本地模型卸载
      try {
        var vramBus = getVramBus()
        if (vramBus) {
          var disposeVramHandler = vramBus.register('local-llm', releaseLocalLlm)
          if (typeof ctx.effect === 'function') {
            ctx.effect(function () { return disposeVramHandler })
          }
        }
      } catch (error) {
        if (typeof console !== 'undefined') console.warn('[local-llm] 注册释放显存 handler 失败', error)
      }

      // 头部按钮的胶囊样式只挂一次；插件卸载/重载时跟着摘掉。
      var headerStyleEl = mountHeaderButtonStyle()
      if (headerStyleEl && typeof ctx.effect === 'function') {
        ctx.effect(function () {
          return function () {
            if (headerStyleEl.parentNode) headerStyleEl.parentNode.removeChild(headerStyleEl)
          }
        })
      }

      // DS Bot 输入框适配样式也只挂一次，规则全部限定在 [data-bt-composer] 之下。
      var composerStyleEl = mountComposerStyle()
      if (composerStyleEl && typeof ctx.effect === 'function') {
        ctx.effect(function () {
          return function () {
            if (composerStyleEl.parentNode) composerStyleEl.parentNode.removeChild(composerStyleEl)
          }
        })
      }

      // 手动启动开关：放在模型选择器左侧（right 列表末尾，紧贴模型选择器）；
      // 旧宿主没有 right 位时退回 activity，再退回输入框底部 dock。
      var registerInActivity = function () {
        try {
          return ctx.slots.register(
            { name: 'conversation.input.activity', id: 'local-llm-switch' },
            LocalServiceToggle
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] activity 位不可用，改挂输入框底部', error)
          try {
            return ctx.slots.register(
              { name: 'conversation.composer.dock', id: 'local-llm-switch' },
              LocalServiceToggle
            )
          } catch (dockError) {
            if (typeof console !== 'undefined') console.warn('[local-llm] 开关挂载失败', dockError)
            return function () {}
          }
        }
      }
      var registerToggle = function () {
        try {
          return ctx.slots.register(
            { name: 'conversation.input.right', id: 'local-llm-switch', order: 1000 },
            LocalServiceToggle
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] right 位不可用，改挂 activity', error)
          return registerInActivity()
        }
      }
      try {
        ctx.slots.inject('conversation.input.right', registerToggle)
      } catch (error) {
        try {
          ctx.slots.inject('conversation.input.activity', registerInActivity)
        } catch (dockError) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 输入框插件位不可用', dockError)
        }
      }

      ctx.slots.inject('settings.section', function () {
        try {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-local-llm',
              order: 118,
              locale: 'local-llm',
              label: function () {
                return '本地语言模型'
              }
            },
            Section
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 注册设置页失败', error)
          return function () {}
        }
      })

      ctx.slots.inject('settings.section.icon', function () {
        try {
          return ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: 'dsh-local-llm',
              order: 118,
              label: function () {
                return '本地语言模型'
              }
            },
            NavigationIcon
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 注册设置图标失败', error)
          return function () {}
        }
      })

      ctx.slots.inject('conversation.chat.assistant-actions', function () {
        try {
          return ctx.slots.register(
            {
              name: 'conversation.chat.assistant-actions',
              id: 'local-llm-review',
              order: 200,
              locale: 'local-llm',
              inject: function (sessionId) {
                return { sessionId: sessionId }
              }
            },
            ReviewAction
          )
        } catch (error) {
          if (typeof console !== 'undefined') console.warn('[local-llm] 注册复核按钮失败', error)
          return function () {}
        }
      })

      mountVramReleaseButton(ctx)
    }

    var inject = ['slots', 'locale']
    exports.apply = apply
    exports.inject = inject
    exports.mountVramReleaseButton = mountVramReleaseButton
    return module.exports
  }
})
