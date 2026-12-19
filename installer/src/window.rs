// SPDX-License-Identifier: MIT
slint::slint! {
    #[edition = "1.19"]
    import { ClientPanel } from "client-panel.slint";
    import { Button, CheckBox, ComboBox, LineEdit, Palette, ProgressIndicator, ScrollView } from "std-widgets.slint";
    export component Setup inherits Window {
        in-out property <bool> en;
        in-out property <bool> busy;
        in-out property <bool> listing;
        in-out property <bool> installed;
        in-out property <bool> finished;
        in-out property <bool> opening;
        in-out property <bool> tray-selected;
        in-out property <bool> options-ready;
        in-out property <bool> start-host: true;
        in-out property <bool> start-login;
        in-out property <string> variant;
        in-out property <bool> machine;
        in-out property <bool> mineru;
        in-out property <bool> mcp;
        in-out property <bool> can-restore;
        in-out property <bool> can-mineru;
        in-out property <bool> can-apply;
        in-out property <bool> removing;
        in-out property <bool> failed;
        in-out property <string> message;
        in-out property <string> current;
        in-out property <string> estimate;
        in-out property <string> destination;
        in-out property <string> data;
        in-out property <string> media;
        in-out property <[string]> variants;
        in-out property <int> selected;
        callback execute(string);
        callback recalculate();
        callback choose(int);
        callback client-config() -> string;
        callback switch-scope();
        callback cancel();
        callback open-program();
        callback later();
        private property <bool> night: Palette.color-scheme == ColorScheme.dark;
        private property <color> ink: night ? #F5F1E5 : #21342C;
        private property <color> muted: night ? #C4C2B2 : #53665A;
        private property <color> leaf: night ? #B3CFAF : #315B46;
        private property <color> rule: night ? #505449 : #D4CEBD;
        private property <bool> editable: !busy && !removing;
        title: en ? "ivoraige · Setup" : "ivoraige · 安装与维护";
        preferred-width: 760px;
        preferred-height: 670px;
        min-width: 700px;
        min-height: 635px;
        background: night ? #242721 : #F5F1E5;
        VerticalLayout {
            padding: 25px;
            spacing: 12px;
            HorizontalLayout {
                spacing: 14px;
                Path {
                    width: 44px; height: 44px;
                    viewbox-width: 100; viewbox-height: 100; fill: root.leaf;
                    commands: "M1.013514 63.6 C35.878378 58.8 67.635135 67.5 83.986486 89 C79.256757 65 53.716216 38.196601 11.824324 38.196601 H1.013514 V0 H64.662162 C85.743243 0 99.662162 14.594595 99.662162 35.810811 V100 H35.202703 C14.256757 100 1.013514 85.405405 1.013514 66.081081 Z";
                }
                VerticalLayout {
                    Text { text: "ivoraige"; font-size: 24px; font-weight: 700; color: root.leaf; }
                    Text { text: root.installed ? root.current : root.en ? "Install on this computer" : "安装到这台电脑"; color: root.muted; }
                }
                Rectangle { horizontal-stretch: 1; }
                Button { text: root.en ? "中文" : "English"; enabled: root.editable;
                    clicked => { root.en = !root.en; if (!root.finished) { root.execute("list"); } } }
            }
            if !root.finished: Rectangle {
                background: root.night ? #2E322A : #FFFCF3;
                border-radius: 14px;
                VerticalLayout {
                    padding: 20px; spacing: 10px;
                    HorizontalLayout {
                        Text { text: root.en ? "Workbench" : "工作台"; color: root.ink; font-size: 19px; font-weight: 600; }
                        Text { text: root.estimate; color: root.leaf; horizontal-alignment: right; }
                    }
                    ComboBox { model: root.variants; current-index <=> root.selected;
                        enabled: (root.editable || root.listing) && root.variants.length > 0;
                        selected(_) => { root.choose(self.current-index); } }
                    HorizontalLayout {
                        spacing: 28px;
                        CheckBox { text: root.en ? "MinerU · PDF adapter" : "MinerU · PDF 适配器";
                            enabled: root.editable && (root.can-mineru || root.mineru); checked <=> root.mineru;
                            toggled => { root.recalculate(); } }
                        CheckBox { text: root.en ? "MCP integration" : "MCP 接口";
                            enabled: root.editable; checked <=> root.mcp; }
                        Rectangle { horizontal-stretch: 1; }
                    }
                    Text { text: root.tray-selected ?
                        (root.en ? "Opens a tray icon. You can choose whether to start the host after installation."
                                 : "打开后显示系统托盘图标，安装完成时可选择是否同时启动后台。")
                        : (root.en ? "Includes runtime, CLI and tray. MinerU models and Python are separate."
                            : "包含运行环境、内核、命令行和托盘。MinerU 模型与 Python 需另行配置。");
                        color: root.muted; wrap: word-wrap; }
                    Rectangle { height: 1px; background: root.rule; }
                    HorizontalLayout {
                        Text { text: root.en ? "Locations" : "安装位置"; color: root.ink; font-size: 19px; font-weight: 600; }
                        ComboBox { model: root.en ? ["Current user", "All users"] : ["仅当前用户", "所有用户"];
                            enabled: root.editable && !root.installed;
                            current-index: root.machine ? 1 : 0;
                            selected(value) => { root.machine = self.current-index == 1; root.switch-scope(); } }
                    }
                    HorizontalLayout {
                        spacing: 8px;
                        Text { width: 84px; text: root.en ? "Program" : "程序目录"; color: root.ink; vertical-alignment: center; }
                        LineEdit { text <=> root.destination; enabled: root.editable && !root.installed; }
                    }
                    HorizontalLayout {
                        spacing: 8px;
                        Text { width: 84px; text: root.en ? "Data" : "数据目录"; color: root.ink; vertical-alignment: center; }
                        LineEdit { text <=> root.data; enabled: root.editable && !root.installed && !root.machine;
                            placeholder-text: root.en ? "Per-user default" : "各账户使用各自的默认目录"; }
                    }
                    HorizontalLayout {
                        spacing: 8px;
                        Text { width: 84px; text: root.en ? "Media" : "安装介质"; color: root.ink; vertical-alignment: center; }
                        LineEdit { text <=> root.media; enabled: root.editable; }
                        Button { text: root.en ? "Refresh" : "刷新列表"; enabled: root.editable; clicked => { root.execute("list"); } }
                    }
                    Text { text: root.machine ? (root.en ? "Requires Program Files write access. No automatic elevation." : "需要 Program Files 写入权限。不会自动提权。")
                        : (root.en ? "Uninstall keeps your data." : "卸载时保留项目、设置和用户数据。"); color: root.muted; }
                }
            }
            if root.finished: ScrollView {
                VerticalLayout {
                    padding: 20px; spacing: 16px;
                    Rectangle { vertical-stretch: 1; }
                    Text {
                        text: root.variant == "core" ? (root.en ? "Your tray is ready" : "仅托盘版已安装")
                            : root.variant == "web" ? (root.en ? "Your Web workbench is ready" : "Web 工作台已安装")
                            : (root.en ? "Your desktop workbench is ready" : "桌面工作台已安装");
                        font-size: 28px; font-weight: 600; color: root.ink;
                    }
                    Text {
                        text: root.variant == "core"
                            ? (root.en ? "Open the tray for basic settings. Right-click its icon to return to settings or check the host."
                                       : "首次打开托盘可进行基础设置。以后右键单击托盘图标，随时修改设置或查看后台状态。")
                            : root.variant == "web"
                                ? (root.en ? "If the browser does not open or the session expires, choose Open again."
                                           : "浏览器没有打开或配对过期时，请再次点击打开。")
                                : (root.en ? "If the desktop cannot open, check WebView2 or repair the installation."
                                           : "若桌面无法打开，请检查 WebView2 运行环境或修复安装。");
                        color: root.muted; wrap: word-wrap;
                    }
                    if root.variant == "core": CheckBox {
                        text: root.en ? "Start the host with the tray" : "同时启动后台";
                        checked <=> root.start-host; enabled: root.options-ready && !root.opening; min-height: 44px;
                    }
                    if root.variant == "core": CheckBox {
                        text: root.en ? "Start at sign-in" : "登录时自动启动";
                        checked <=> root.start-login; enabled: root.options-ready && !root.opening; min-height: 44px;
                    }
                    if root.variant == "core" && !root.options-ready: Text {
                        text: root.en ? "Startup options are unavailable. Check them from the tray menu."
                                      : "暂时无法读取启动选项，请从托盘菜单查看。";
                        color: root.muted; wrap: word-wrap;
                    }
                    if root.mcp: ClientPanel {
                        en: root.en; busy: root.busy; generate() => { return root.client-config(); }
                    }
                    Text { text: root.en ? "Open later using ivoraige.cmd in the install folder." : "稍后可从程序目录运行 ivoraige.cmd。";
                        color: root.muted; wrap: word-wrap; }
                    Rectangle { vertical-stretch: 1; }
                }
            }
            if root.busy: ProgressIndicator { indeterminate: true; }
            Text { text: root.opening && !root.failed ? (root.en ? "Opening… Check the tray for status." : "正在打开… 可从托盘查看状态。") :
                root.finished && !root.failed ? (root.en ? "You can open ivoraige now or later." : "可以立即打开，也可以稍后从安装目录启动。") :
                root.removing ? (root.en ? "Remove program files and keep all user data?" : "确认卸载程序并保留全部用户数据？") : root.message;
                color: root.failed || root.removing ? (root.night ? #ffbba5 : #943919) : root.ink;
                wrap: word-wrap; min-height: 36px; }
            if root.finished: HorizontalLayout {
                spacing: 12px;
                Rectangle { horizontal-stretch: 1; }
                Button { text: root.opening ? (root.en ? "Close" : "关闭") : (root.en ? "Open later" : "稍后打开");
                    min-height: 44px; clicked => { root.later(); } }
                Button {
                    text: root.variant == "core" ? (root.start-host && root.options-ready ?
                            (root.en ? "Start tray and host" : "启动托盘与后台") : (root.en ? "Start tray" : "启动托盘"))
                        : root.variant == "web" ? (root.en ? "Open Web workbench" : "打开 Web 工作台")
                        : (root.en ? "Open ivoraige" : "打开 ivoraige");
                    min-height: 44px; primary: true; clicked => { root.open-program(); }
                }
            }
            if !root.finished: HorizontalLayout {
                spacing: 10px;
                if root.installed && !root.removing: Button { text: root.en ? "Open" : "打开"; enabled: root.editable; clicked => { root.open-program(); } }
                if root.installed && !root.removing: Button { text: root.en ? "Uninstall…" : "卸载…"; enabled: root.editable;
                    clicked => { root.removing = true; } }
                if root.installed && !root.removing: Button { text: root.en ? "Roll back" : "回退上一版"; enabled: root.editable && root.can-restore;
                    clicked => { root.execute("rollback"); } }
                Rectangle { horizontal-stretch: 1; }
                if root.busy || root.removing: Button { text: root.en ? "Cancel" : "取消";
                    clicked => { if (root.removing) { root.removing = false; } else { root.cancel(); } } }
                if root.removing: Button { text: root.en ? "Confirm uninstall" : "确认卸载";
                    clicked => { root.removing = false; root.execute("uninstall"); } }
                if !root.removing: Button {
                    text: root.installed ? (root.en ? "Apply / repair" : "应用选择或修复") : (root.en ? "Install" : "开始安装");
                    primary: true; enabled: root.editable && root.can-apply;
                    clicked => { root.execute(root.installed ? "modify" : "install"); }
                }
            }
        }
    }
}
