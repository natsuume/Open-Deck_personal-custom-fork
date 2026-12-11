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
        //ヘルパーへ伝える有効 / 無効
        this.is_enabled = false;
        //ヘルパーを注入した iframe と document、ヘルパーのスクリプトが読み込み済みか
        let helper_frame = null;
        let helper_document = null;
        let is_helper_loaded = false;

        //ヘルパーを注入した document へ、トークンと今の有効 / 無効を付けたイベントを送る
        const dispatch_to_helper = (event_name) => {
            helper_document.dispatchEvent(new CustomEvent(event_name, {
                bubbles: true,
                composed: true,
                detail: JSON.stringify({ token: this.opd_send_media_info_token, enabled: this.is_enabled })
            }));
        };
        //iframe がヘルパーを注入した document を表示したままかどうか (別オリジンなどで中身を読めないときは false)
        const is_helper_document_current = () => {
            try {
                return helper_frame?.contentWindow?.document === helper_document;
            } catch (error) {
                return false;
            }
        };

        this.SetEnabled = (is_enabled) => {
            this.is_enabled = is_enabled === true;
            //読み込み前なら、読み込み後に送る 'opd_send_media_info_init' がこの値を運ぶ
            if (!is_helper_loaded || !is_helper_document_current()) return;
            dispatch_to_helper('opd_media_viewer_set_enabled');
        };
        this.Init = (column_frame, is_enabled) => {
            this.is_enabled = is_enabled === true;
            const column_window = column_frame.contentWindow;
            helper_frame = column_frame;
            helper_document = column_window.document;
            //ヘルパースクリプト追加
            const helper_script = helper_document.createElement('script');
            helper_script.src = chrome.runtime.getURL("extensions/media_viewer_block_helper.js");

            this.opd_send_media_info_token = crypto.randomUUID();
            helper_script.addEventListener('load', () => {
                is_helper_loaded = true;
                dispatch_to_helper('opd_send_media_info_init');
            });

            helper_document.head.appendChild(helper_script);
        }
    }
}
