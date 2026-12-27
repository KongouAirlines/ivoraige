// SPDX-License-Identifier: MIT
slint::slint! {
    #[edition = "1.19"]
    import { ClientPanel } from "client-panel.slint";
    import { AboutSlint, Button, CheckBox, ComboBox, LineEdit, Palette, ScrollView, TextEdit } from "std-widgets.slint";

    export component BasicSettings inherits Window {
        in-out property <bool> en;
        in property <bool> first;
        in property <string> version;
        in-out property <bool> about;
        in-out property <bool> busy;
        in-out property <bool> waiting;
        in-out property <bool> close-after-stop;
        in-out property <bool> ready;
        in-out property <bool> can-start;
        in-out property <bool> options-ready;
        in-out property <bool> start-host;
        in-out property <bool> start-login;
        in-out property <bool> saved;
        in-out property <bool> preview;
        in-out property <bool> provider;
        in-out property <string> repair-label;
        in-out property <bool> local;
        in-out property <string> status;
        in-out property <string> message;
        in-out property <string> selected;
        in-out property <string> sample;
        in-out property <string> translation;
        in-out property <string> recovery;
        in-out property <string> task-id;
        in-out property <bool> unchanged;
        in-out property <[string]> languages;
        in-out property <[string]> services;
        in-out property <int> locale;
        in-out property <int> source;
        in-out property <int> target;
        in-out property <int> service;
        in-out property <string> model-id;
        in-out property <string> secret;
        in-out property <int> suggested;
        in-out property <string> suggestion;
        callback request(string);
        in-out property <bool> mcp;
        callback client-config() -> string;
        callback update-service();
        callback update-language(int);
        callback switch-locale();
        callback finish(string, string);
        private property <bool> night: Palette.color-scheme == ColorScheme.dark;
        private property <color> ink: night ? #F5F1E5 : #21342C;
        private property <color> muted: night ? #C4C2B2 : #53665A;
        private property <color> leaf: night ? #B3CFAF : #315B46;
        private property <bool> needs-key: provider || repair-label != "";
        private property <bool> valid: !ready || (source != target && (!provider || model-id != "") &&
            (!needs-key || local || secret != ""));
        title: en ? "ivoraige · Basic settings" : "ivoraige · 基础设置";
        preferred-width: 540px;
        preferred-height: 570px;
        min-width: 430px;
        min-height: 400px;
        background: night ? #242721 : #F5F1E5;

        MenuBar {
            Menu {
                title: root.en ? "Help" : "帮助";
                MenuItem {
                    title: root.en ? "About ivoraige" : "关于 ivoraige";
                    enabled: !root.busy;
                    activated => { root.about = true; }
                }
            }
        }
        if root.about: VerticalLayout {
            padding: 22px;
            spacing: 12px;
            alignment: center;
            Text { text: "ivoraige " + root.version; color: root.leaf; font-size: 23px; horizontal-alignment: center; }
            HorizontalLayout {
                alignment: center;
                AboutSlint { width: 240px; height: 164px; }
            }
            HorizontalLayout {
                alignment: center;
                Button { text: root.en ? "Back to settings" : "返回设置"; clicked => { root.about = false; } }
            }
        }
        VerticalLayout {
            visible: !root.about;
            spacing: 12px;
            padding: 22px;
            Text {
                text: root.saved ? (root.en ? "Settings saved" : "设置已保存") :
                    root.first ? (root.en ? "Hello. Welcome to ivoraige." : "你好。欢迎使用 ivoraige") :
                    (root.en ? "Basic settings" : "基础设置");
                color: root.leaf; font-size: 23px; font-weight: 600;
            }
            HorizontalLayout {
                spacing: 8px;
                Text { text: root.status; color: root.muted; vertical-alignment: center; }
                Rectangle { horizontal-stretch: 1; }
                if !root.preview: Button { text: root.en ? "Refresh" : "刷新"; enabled: !root.busy;
                    clicked => { root.request("load"); } }
                if root.can-start: Button { text: root.en ? "Start host and continue" : "启动后台并继续";
                    enabled: !root.busy; clicked => { root.request("start"); } }
            }
            Rectangle {
                background: root.night ? #2E322A : #FFFCF3;
                border-radius: 14px;
                ScrollView {
                    x: 12px; y: 10px; width: parent.width - 24px; height: parent.height - 20px;
                    VerticalLayout {
                        padding: 6px;
                        spacing: 10px;
                        if !root.saved: VerticalLayout {
                            spacing: 10px;
                            HorizontalLayout {
                                spacing: 10px;
                                Text { text: root.en ? "Interface" : "界面语言"; color: root.ink; vertical-alignment: center; }
                                ComboBox { model: [root.en ? "System" : "跟随系统", "中文", "English"];
                                    current-index <=> root.locale; enabled: !root.busy && root.ready;
                                    selected(_) => { root.switch-locale(); } }
                            }
                            if root.ready: HorizontalLayout {
                                spacing: 12px;
                                VerticalLayout {
                                    spacing: 5px;
                                    Text { text: root.en ? "Source" : "原文语言"; color: root.muted; }
                                    ComboBox { model: root.languages; current-index <=> root.source; enabled: !root.busy;
                                        selected(_) => { root.update-language(0); } }
                                }
                                VerticalLayout {
                                    spacing: 5px;
                                    Text { text: root.en ? "Target" : "目标语言"; color: root.muted; }
                                    ComboBox { model: root.languages; current-index <=> root.target; enabled: !root.busy;
                                        selected(_) => { root.update-language(1); } }
                                }
                            }
                            if root.ready: VerticalLayout {
                                spacing: 5px;
                                Text { text: root.en ? "Default translation service" : "默认翻译服务"; color: root.ink; }
                                ComboBox { model: root.services; current-index <=> root.service; enabled: !root.busy;
                                    selected(_) => { root.update-service(); } }
                                if root.service == 0 && root.suggested > 0: Button {
                                    text: root.suggestion; enabled: !root.busy;
                                    clicked => { root.service = root.suggested; root.update-service(); }
                                }
                                if root.repair-label != "": Text {
                                    text: root.repair-label; color: root.ink; wrap: word-wrap;
                                }
                                if root.needs-key: HorizontalLayout {
                                    spacing: 8px;
                                    if root.provider: VerticalLayout {
                                        spacing: 4px;
                                        Text { text: root.en ? "Model ID" : "模型 ID"; color: root.muted; }
                                        LineEdit { text <=> root.model-id; enabled: !root.busy; }
                                    }
                                    VerticalLayout {
                                        spacing: 4px;
                                        Text { text: root.local ? (root.en ? "Optional key" : "密钥（选填）") :
                                            (root.en ? "API key" : "密钥"); color: root.muted; }
                                        LineEdit { text <=> root.secret; enabled: !root.busy; input-type: password; }
                                    }
                                }
                            }
                            if !root.ready: Text {
                                text: root.en ? "Connect to the host to set languages or try a translation."
                                    : "连接后台后可选择语言、添加服务或试译。";
                                color: root.muted; wrap: word-wrap;
                            }
                            CheckBox { text: root.en ? "Start the host with the tray" : "启动托盘时同时启动后台";
                                checked <=> root.start-host; enabled: root.options-ready && !root.busy; min-height: 34px; }
                            CheckBox { text: root.en ? "Start at sign-in" : "登录时自动启动";
                                checked <=> root.start-login; enabled: root.options-ready && !root.busy; min-height: 34px; }
                        }
                        if root.saved: VerticalLayout {
                            spacing: 12px;
                            Text { text: root.selected; color: root.ink; wrap: word-wrap; }
                            if root.preview: Text { text: root.sample; font-size: 18px; color: root.ink; wrap: word-wrap; }
                            if root.preview && root.translation == "" && !root.unchanged && root.recovery == "": Button {
                                enabled: !root.busy; text: root.en ? "Translate" : "翻译";
                                clicked => { root.request("sample"); }
                            }
                            if root.task-id != "": Button {
                                enabled: !root.busy; text: root.en ? "Read original result" : "读取原任务结果";
                                clicked => { root.request("result"); }
                            }
                            if root.recovery != "": VerticalLayout {
                                spacing: 4px;
                                Text { color: root.muted; wrap: word-wrap;
                                    text: root.en ? "In the installation folder, run" : "也可在安装目录执行"; }
                                TextEdit { text: root.recovery; read-only: true; wrap: char-wrap; min-height: 90px; }
                            }
                            if root.translation != "": TextEdit { text: root.translation; read-only: true; wrap: word-wrap; min-height: 120px; }
                            if !root.preview && root.sample != "": Button {
                                text: root.en ? "Try a sample" : "试译示例";
                                enabled: !root.busy; clicked => { root.preview = true; }
                            }
                            Button { text: root.en ? "Edit settings" : "修改设置"; enabled: !root.busy;
                                clicked => { root.request("load"); } }
                        }
                        if root.mcp: ClientPanel {
                            en: root.en; busy: root.busy; generate() => { return root.client-config(); }
                        }
                        if !root.mcp: Text {
                            text: root.en ? "To connect an AI client, add MCP in installation maintenance." :
                                "如需连接 AI 客户端，可在安装维护中添加 MCP。";
                            color: root.muted; wrap: word-wrap;
                        }
                        Rectangle { vertical-stretch: 1; }
                    }
                }
            }
            Text { text: root.message; color: root.muted; wrap: word-wrap; }
            HorizontalLayout {
                spacing: 10px;
                Rectangle { horizontal-stretch: 1; }
                if !root.saved: Button {
                    text: root.en ? "Set up later" : "稍后设置"; enabled: !root.busy;
                    clicked => { root.request("skip"); }
                }
                Button {
                    text: root.waiting ? (root.en ? "Stop waiting" : "停止等待") :
                        root.saved ? (root.en ? "Done" : "关闭") :
                        root.ready ? (root.en ? "Finish setup" : "完成设置") : (root.en ? "Save startup options" : "保存启动选项");
                    enabled: root.waiting || (!root.busy && (root.saved || (root.valid && (root.ready || root.options-ready))));
                    primary: true;
                    clicked => { root.request(root.waiting ? "stop" : root.saved ? "close" : "save"); }
                }
            }
        }
    }
}
