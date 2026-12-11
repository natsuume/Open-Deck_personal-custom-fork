//メディアビューワー停止用
//カラムの iframe の page world で動き、ポストのメディアのクリックを capture で受けて X 本来の表示 (カラム内で開く) を止め、メディアの情報を親 (deck) の document へ送る。
//content script 側 (extensions/media_viewer_block.js の OpdMediaViewerBlocker) が iframe の load ごとに注入する。
//
//受け取るイベント (iframe の document に届く。detail は JSON 文字列):
//  'opd_send_media_info_init'      {token, enabled}  注入したスクリプトの読み込み後に 1 回届く。token を保持し、有効 / 無効を enabled (boolean) にする
//  'opd_media_viewer_set_enabled'  {token, enabled}  全体設定の変更で届く。token が保持している値と同じときだけ、有効 / 無効を enabled にする
//送るイベント (親の document へ。detail は JSON 文字列):
//  'opd_send_media_info'           {token, media_info, selected_index}  メディアのクリックを止めたときに送る
//
//有効 / 無効: 'opd_send_media_info_init' が届くまでは無効として扱う。enabled が true でない値は無効として扱う。
//  無効のあいだはクリックのハンドラの先頭で何もせずに戻り、Alt (Option) キーの分岐も通らない (クリックは X 本来の動作のままになる)
//有効でも、次のときはクリックを止めない:
//  メディアの情報を取れなかったとき (Twitter Card など、Relay Store からの取得で例外が起きたときを含む)
//  動画・GIF に、ビューワーが再生できる mp4 の URL が無いメディアが 1 つでもあるとき
//  メディア以外 (本文・ボタンなど) へのクリックと、見つけたメディアの一覧にクリックしたメディアが含まれないとき (新クライアント)
//  Alt (Option) キー付きのクリックは、画像・動画を包むリンクへのクリックだけを止め、修飾キーの無いクリックでリンクを開き直す
(() => {
    let opd_send_media_info_token = null;
    //メディアのクリックをポップアップ表示へ回すかどうか。'opd_send_media_info_init' が届くまでは無効
    let is_media_viewer_enabled = false;
    //Alt 付きクリックの分岐がリンクを開き直すために合成したクリックの処理中かどうか (合成したクリックをこのヘルパー自身が再び処理しないため)
    let is_reclicking_media_link = false;
    const is_new_client = Object.keys(document.querySelector('html').dataset).some(key=>['appEnv', 'appVersion'].includes(key));
    //カラム側の画像表示を停止させて、表示画像などの情報をOPD側に渡す
    /*
    TODO:ツイートページのツイートに画像や動画付きの引用が付いていて、引用のメディアをクリックした際に元のメディアが表示される問題を修正する。
    ※引用を開いた際の判定と引用のメディア情報を抽出する方法を調査する
    */
    document.addEventListener("click", (e) => {
        //無効のあいだはクリックに何もせず、X 本来の動作に任せる (Alt キーの分岐もクリックを止めるため、その前で戻る)
        //合成したクリックは X 本来の動作でリンクを開くため、何もせずに戻る
        if (!is_media_viewer_enabled || is_reclicking_media_link) return;

        //Alt(Option)キーが押されている場合はメディアビューワーを使用しないようにする
        if (e.altKey) {
            const target_root = e.target.closest('div[data-testid="cellInnerDiv"]');
            //画像・動画を包むリンクへのクリックに限り、修飾キーの無いクリックでリンクを開き直す。
            //それ以外 (本文・ボタン・リンクの無い動画など) の Alt 付きクリックは、止めずに X とブラウザの既定の動作に任せる
            const media_target = e.target.closest('img, div[data-testid="videoComponent"]');
            const media_link = media_target ? e.target.closest('a[href]') : null;
            if (target_root && media_link) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                //click() は同期でイベントを送るため、送り終えるまでのあいだだけ印を立てる
                is_reclicking_media_link = true;
                try {
                    media_link.click();
                } finally {
                    is_reclicking_media_link = false;
                }
            }
            return;
        }

        //引用の場合に格納される
        let quoted = e.target.closest('div.mx-auto.aspect-video, div[tabindex="0"][role="link"]');

        // 通常のメディア付きツイート
        let img = e.target.closest('img, div[data-testid="videoComponent"]');

        if(!img && is_new_client){
            //新クライアント向けのフォールバック
            img = e.target;
            while(img && !get_props(img, "Fiber")) img = img.parentElement;
        }

        if (!img) return;

        //プレイヤーが動作している場合のPropsを取得する
        let video_wrapper_props = null;
        if(img.getAttribute("data-testid") === "videoComponent"){
            video_wrapper_props = get_props(img.querySelector('div[tabindex="0"]'), "Props");
        }

        //ルートのPropsを取得
        let root_props = get_props(img.closest('div[aria-labelledby][id]'), "Props");//:not([data-testid="card.wrapper"])
        if(quoted){
            root_props = get_props(quoted, "Props");
        }

        //新クライアント向けのフォールバック
        if(!root_props){
            root_props = get_props(img, "Props");
        }

        //プレイヤーが存在している場合の現在再生ソースを取得
        const current_video_source = video_wrapper_props?.children?.props?.playerState;

        let selected_media_url = null;

        //メディアソースの一覧を取得
        let media_details = root_props?.children?.[1]?.props?.children?.[0]?.props?.mediaDetails;
        if(!media_details){
            //新クライアント向けのフォールバック
            //Fiberを走査して最寄りのポストのメディア一覧とクリックされたメディアを取得する
            //DOM 要素が持つ Fiber は前回の描画の側 (alternate) のことがあるため、props を読む Fiber は現在コミットされている側へ解決してから読む。
            //解決は根までたどることがあるため、メディアかポストの props を持つ Fiber だけで行う (メディア以外のクリックで、訪れる Fiber ごとに解決しない)
            for(let fiber = get_props(img, "Fiber"); fiber; fiber = fiber.return){
                if (fiber.memoizedProps?.media || fiber.memoizedProps?.tweet) fiber = get_current_fiber(fiber);
                selected_media_url ??= fiber.memoizedProps?.media?.media_url_https;
                const media_entities = fiber.memoizedProps?.tweet?.media_entities2;
                if(media_entities?.length){
                    //メディア自身の領域のクリックで、一覧にクリックしたメディアが含まれるときだけ使う
                    //(引用ポストのメディアをクリックしたときに、外側のポストの一覧を取り違えないため)
                    if(includes_media_url(media_entities, selected_media_url)) media_details = media_entities;
                    break;
                }
            }
        }

        //引用の場合のメディアソースの一覧を取得
        let media_details_quoted = root_props?.children?.[2]?.props?.tweet?.extended_entities?.media;
        if(quoted){
            media_details_quoted = root_props?.children?.[0]?.[0]?.props?.children?.[1]?.props?.children?.[5]?.props?.children?.props?.mediaDetails;
            
            //小さいサイズ表示になっている引用画像を取得する
            if(!media_details_quoted){
                media_details_quoted = root_props?.children?.[0]?.[0]?.props?.children?.[1]?.props?.children?.[0]?.props?.children?.[1]?.props?.children?.props?.mediaDetails;
            }

            //新クライアント向けのフォールバック (Fiber の走査と同じく、メディア自身の領域のクリックで、一覧にクリックしたメディアが含まれるときに限る。
            //引用の本文のクリックは X 本来の動作でポストを開く)
            const quoted_media_entities = root_props?.children?.props?.tweet?.media_entities2;
            if(!media_details_quoted && includes_media_url(quoted_media_entities, selected_media_url)){
                media_details ??= quoted_media_entities;
            }
        }

        //TwitterCardなどの場合は、一旦対象外とする
        if(!media_details && !media_details_quoted) return;

        media_details ??= media_details_quoted;

        //Relay内部データなどの不要なデータを減らす
        media_details = media_details.map(({ __fragments, __fragmentOwner, ...plain_media }) => plain_media);

        //新クライアントは動画情報などをRelayStoreへ格納しているので、情報をストアから都度取得する
        //クリックを止めた後で例外が起きるとポップアップも X 本来の表示も開かなくなるため、止める前に取得し、失敗したらクリックを止めずに X 本来の動作に任せる
        try {
            const relay_environment = get_relay_environment(img);
            if (is_new_client && relay_environment) {
                const source = relay_environment.getStore().getSource();
                media_details = media_details.map((media) => {
                    const record = source.get(media.__id);
                    const video_info = source.get(record?.video_info?.__ref);
                    //ストアにレコードが無いときは、元の id_str (保存するファイルの名前に使う) を残す
                    return { ...media, ...(record?.id_str && { id_str: record.id_str }), ...(video_info && { video_info: { ...video_info, variants: video_info.variants.__refs.map((ref) => ({ ...source.get(ref) })) } }) };
                });
            }
        } catch (error) {
            console.warn("Open-Deck: メディアの情報を Relay Store から取得できなかったため、X 本来の表示で開きます", error);
            return;
        }

        //動画・GIF に、ビューワーが再生できる URL (mp4 の variant。ビューワーの getVideoUrl と同じ条件) が無いメディアが 1 つでもあれば、クリックを止めずに X 本来の再生に任せる
        //(Relay Store にレコードが無いときや、mp4 以外の形式しか無いときに、何も再生されないポップアップを開かないため)
        const has_unplayable_video = media_details.some((media) => ["animated_gif", "video"].includes(media?.type)
            && !(Array.isArray(media.video_info?.variants) && media.video_info.variants.some((variant) => variant?.content_type === "video/mp4" && variant.url)));
        if (has_unplayable_video) return;

        //ビューワー自体の動作を止める
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        //動画をミュートにする (新クライアントのフォールバックでは、クリックした video 要素そのものが img に入る)
        const video_elem = img.tagName === "VIDEO" ? img : img.querySelector("video");
        if(video_elem){
            video_elem.pause();
            video_elem.muted = true;
        }

        //画像の現在値とメディア情報を送信する
        let is_send = false;
        for (let index = 0; index < media_details.length; index++) {
            const media = media_details[index];
            if(img?.src?.match(media.media_url_https?.replaceAll(/.jpg|.png/g, ""))){
                window.parent.document.dispatchEvent(new CustomEvent('opd_send_media_info', {
                    bubbles: true,
                    composed: true,
                    detail: JSON.stringify({ token:opd_send_media_info_token, media_info:media_details, selected_index:index })
                }));
                is_send = true;
                break;
            }else if(current_video_source?.posterImage === media?.media_url_https || (selected_media_url && selected_media_url === media?.media_url_https)){
                window.parent.document.dispatchEvent(new CustomEvent('opd_send_media_info', {
                    bubbles: true,
                    composed: true,
                    detail: JSON.stringify({ token:opd_send_media_info_token, media_info:media_details, selected_index:index })
                }));
                is_send = true;
                break;
            }
        }
        //現在値が取得できなかった場合は0で送信する
        if(!is_send){
            window.parent.document.dispatchEvent(new CustomEvent('opd_send_media_info', {
                bubbles: true,
                composed: true,
                detail: JSON.stringify({ token:opd_send_media_info_token, media_info:media_details, selected_index:0 })
            }));
        }
    }, true);
    //ReactProps取得関数
    function get_props(elem, type){
        if (!elem) return;
        const prop_type = type === "Props" ? type : "Fiber";
        const propsKey = Object.getOwnPropertyNames(elem).find(k => k.includes(`__react${prop_type}$`));
        return propsKey ? elem[propsKey] : null;
    }
    //メディアの一覧 (media_entities2) が、クリックしたメディア (media_url_https) を含むかどうか
    function includes_media_url(media_entities, media_url){
        if (!media_url || !Array.isArray(media_entities)) return false;
        return media_entities.some((media) => media?.media_url_https === media_url);
    }
    //fiber と fiber.alternate のうち、現在コミットされている tree に属する側を返す (React の findCurrentFiberUsingSlowPath 相当)。
    //ヘルパーはそれぞれ別のスクリプトとして注入するため、extensions/auto_reload_helper.js の get_current_fiber と同じ実装をここにも置く。
    //fiber 単体には current かどうかの印が無く、return ポインタは bailout した親の古い側を指し続けることがあるため、
    //両方から親を同時にたどり、HostRoot (tag 3) に着いたときに root.stateNode.current と一致した側を current と判定する。
    //判定できない構造に出会ったときは fiber をそのまま返す
    function get_current_fiber(fiber){
        const alternate = fiber.alternate;
        if (!alternate) return fiber;
        const HOST_ROOT_TAG = 3;
        const MAX_DEPTH = 10000;
        let a = fiber;
        let b = alternate;
        for (let depth = 0; depth < MAX_DEPTH; depth++) {
            const parent_a = a.return;
            if (!parent_a) break;
            const parent_b = parent_a.alternate;
            if (!parent_b) {
                //親に alternate が無ければ、その親までは 1 本道なので親から先を同じ手順でたどる。
                //その親が根 (return が無い) なら根そのものを判定対象にする
                const next_parent = parent_a.return;
                if (!next_parent) {
                    a = b = parent_a;
                    break;
                }
                a = b = next_parent;
                continue;
            }
            if (parent_a.child === parent_b.child) {
                //両方の親が同じ子リストを共有している (親が子を複製せずに bailout した) 場合、
                //そのリストに載っている側は複製されていない = 今も current なので、ここで確定する。
                //古い側の return は古い親を指し続けることがあるため、親へ進んで判定を続けてはいけない
                let child = parent_a.child;
                while (child) {
                    if (child === a) return fiber;
                    if (child === b) return alternate;
                    child = child.sibling;
                }
                return fiber;
            }
            if (a.return !== b.return) {
                //return ポインタが交差することは無い前提で、それぞれの親をそのまま採用する
                a = parent_a;
                b = parent_b;
                continue;
            }
            //a と b が同じ親を指しているが親同士は子リストを共有していない場合、どちらの親の子リストに属するかで側を決める
            const pick_side = (children_of, parent_of_a, parent_of_b) => {
                let child = children_of.child;
                while (child) {
                    if (child === a) { a = parent_of_a; b = parent_of_b; return true; }
                    if (child === b) { a = parent_of_b; b = parent_of_a; return true; }
                    child = child.sibling;
                }
                return false;
            };
            if (!pick_side(parent_a, parent_a, parent_b) && !pick_side(parent_b, parent_b, parent_a)) return fiber;
        }
        if (a.tag !== HOST_ROOT_TAG) return fiber;
        return a.stateNode?.current === a ? fiber : alternate;
    }
    //RelayStore取得関数
    function get_relay_environment(elem){
        for (let fiber = get_props(elem, "Fiber"); fiber; fiber = fiber.return) {
            const environment = fiber.memoizedProps?.environment;
            if (environment?.getStore) return environment;
        }
    }
    //機能動作用のトークンと、有効 / 無効の初期値を設定
    document.addEventListener('opd_send_media_info_init', (e)=>{
        const detail = JSON.parse(e.detail);
        opd_send_media_info_token = detail.token;
        is_media_viewer_enabled = detail.enabled === true;
    }, true);
    //全体設定の変更で、有効 / 無効を切り替える (保持しているトークンと同じときだけ)
    document.addEventListener('opd_media_viewer_set_enabled', (e)=>{
        const detail = JSON.parse(e.detail);
        if (opd_send_media_info_token === null || detail.token !== opd_send_media_info_token) return;
        is_media_viewer_enabled = detail.enabled === true;
    }, true);
})();