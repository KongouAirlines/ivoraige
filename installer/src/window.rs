// SPDX-License-Identifier: MIT
slint::slint! {
    #[edition = "1.19"]
    import { Button, CheckBox, ComboBox, LineEdit, Palette, ProgressIndicator } from "std-widgets.slint";
    export component Setup inherits Window {
        in-out property <bool> en;
        in-out property <bool> busy;
        in-out property <bool> installed;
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
        callback switch-scope();
        callback cancel();
        callback open-program();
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
                    clicked => { root.en = !root.en; root.execute("list"); } }
            }
            Rectangle {
                background: root.night ? #2E322A : #FFFCF3;
                border-radius: 14px;
                VerticalLayout {
                    padding: 20px; spacing: 10px;
                    HorizontalLayout {
                        Text { text: root.en ? "Workbench" : "工作台"; color: root.ink; font-size: 19px; font-weight: 600; }
                        Text { text: root.estimate; color: root.leaf; horizontal-alignment: right; }
                    }
                    ComboBox { model: root.variants; current-index <=> root.selected;
                        enabled: root.editable && root.variants.length > 0;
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
                    Text { text: root.en ? "Includes runtime, CLI and tray. MinerU models and Python are separate."
                        : "包含运行环境、内核、命令行和托盘。MinerU 模型与 Python 需另行配置。"; color: root.muted; wrap: word-wrap; }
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
            if root.busy: ProgressIndicator { indeterminate: true; }
            Text { text: root.removing ? (root.en ? "Remove program files and keep all user data?" : "确认卸载程序并保留全部用户数据？") : root.message;
                color: root.failed || root.removing ? (root.night ? #ffbba5 : #943919) : root.ink;
                wrap: word-wrap; min-height: 36px; }
            HorizontalLayout {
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
