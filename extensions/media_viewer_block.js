// メディアビューワー停止用
//カラムの iframe へヘルパー (extensions/media_viewer_block_helper.js) を注入し、メディアのクリックをポップアップ表示へ回すかどうか (有効 / 無効) をヘルパーへ伝える。
//イベントの契約はヘルパーの先頭コメントに書く。
//  Init(column_frame, is_enabled)   iframe の今の document へヘルパーを注入する。ヘルパーの読み込み後に 'opd_send_media_info_init' ({token, enabled}) を送る。
//                                   enabled には送る時点の有効 / 無効を入れる (読み込み前に SetEnabled で変えた値も反映される)
//  SetEnabled(is_enabled)           有効 / 無効を変え、ヘルパーが読み込み済みで、iframe が注入先の document を表示したままなら 'opd_media_viewer_set_enabled' ({token, enabled}) を送る。
//                                   iframe が別の document を読み込んだ後は送らない (次の load で注入する新しいヘルパーが、その時点の全体設定を受け取る)
class OpdMediaViewerBlocker {
    constructor() {
        this.opd_send_media_info_token = null;
        //有効 / 無効の切り替え (未実装の骨格)
        this.SetEnabled = (is_enabled) => {};
        this.Init = (column_frame) => {
            const column_window = column_frame.contentWindow;
            //ヘルパースクリプト追加
            const helper_script = column_window.document.createElement('script');
            helper_script.src = chrome.runtime.getURL("extensions/media_viewer_block_helper.js");

            this.opd_send_media_info_token = crypto.randomUUID();
            helper_script.addEventListener('load', () => {
                column_window.document.dispatchEvent(new CustomEvent('opd_send_media_info_init', {
                    bubbles: true,
                    composed: true,
                    detail: JSON.stringify({ token: this.opd_send_media_info_token })
                }));
            });

            column_window.document.head.appendChild(helper_script);
        }
    }
}