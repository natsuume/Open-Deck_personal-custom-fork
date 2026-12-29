//===== プロファイルのファイル書き出し・読み込み =====
//表示中のプロファイル 1 件を JSON ファイルに書き出し、別の PC の Open-Deck で読み込むための処理。
//このファイルは、ファイルの中身の組み立てと検証だけを行う (DOM・chrome.storage は扱わない)。
//ボタン・ダイアログ・保存は content.js の run() が担う。content.js より先に読み込む。
//
//ファイル形式 (UTF-8 の JSON):
//  {
//    format: "open-deck-profile",
//    format_version: 1,
//    extension_version: string,     // 書き出した拡張の version (調査用。読み込み時は使わない)
//    exported_at: string,           // 書き出した日時 (ISO 8601。読み込み時は使わない)
//    profile: {name, profile: [column...], settings_schema_version, global_settings}   // opd_profile_store の 1 要素と同じ形
//  }
//  全体設定はプロファイルに含まれる。API の残り回数・ハッシュタグの保存値・ほかのプロファイルは含めない。
//
//書き出し (サイドバーの #profile_export):
//  画面の現在のカラム構成と全体設定をファイルにし、ダウンロードする。保存値は変えない。
//読み込み (サイドバーの #profile_import):
//  ファイルを選ぶ → 検証 → カラム構成を示して確認 → 表示中のプロファイルだけを置き換えて保存し、デッキを組み立て直す。
//  ほかのプロファイルとプロファイル番号は変えない。検証か保存に失敗した場合と確認をキャンセルした場合は、保存値も画面も変えない。
//  保存の直前に、保存済みのプロファイルがメモリ上の profile_store と違っていれば (別のタブが変更した場合)、その変更を消さないように中止し、ページを再読み込みする。
//  読み込みと同時か後に、前から開いていた別のタブが保存すると、そのタブの古い内容で上書きされる。これはプロファイルの保存・削除と共通の制限。
//  古い settings_schema_version と範囲外の設定値は、起動時と同じ normalize_profile_store で補正する。
//デッキ内で処理するのは、カラムの操作のたびに column_settings_save がメモリ上の profile_store 全体を保存し、別ウィンドウから書いた保存値を上書きするため。
const PROFILE_FILE_FORMAT = "open-deck-profile";
const PROFILE_FILE_FORMAT_VERSION = 1;
//書き出したファイルに現れるカラム種別。画面を構成する種別 (前の 3 つ) と、内容を表示する種別 (後の 3 つ)
const PROFILE_FILE_COLUMN_TYPES = ["dsp_column", "main_bar_empty_column", "empty_column", "home", "notification", "explore"];
//プロファイル 1 件をファイルの中身 (JSON 文字列) にする
//profile: opd_profile_store の 1 要素、extension_version: 拡張の version、exported_date: 書き出した日時 (Date)
function build_profile_file_text(profile, extension_version, exported_date){
    return JSON.stringify({
        format: PROFILE_FILE_FORMAT,
        format_version: PROFILE_FILE_FORMAT_VERSION,
        extension_version: extension_version,
        exported_at: exported_date.toISOString(),
        profile: profile,
    }, null, 2);
}
//書き出すファイルの名前を作る。形式は open-deck-profile-P<番号>-<YYYYMMDD>-<HHMMSS>.json (日時は端末の現地時刻)
function build_profile_file_name(profile_number, exported_date){
    const to_two_digits = (value) => String(value).padStart(2, "0");
    const date_text = `${exported_date.getFullYear()}${to_two_digits(exported_date.getMonth() + 1)}${to_two_digits(exported_date.getDate())}`;
    const time_text = `${to_two_digits(exported_date.getHours())}${to_two_digits(exported_date.getMinutes())}${to_two_digits(exported_date.getSeconds())}`;
    return `open-deck-profile-P${profile_number}-${date_text}-${time_text}.json`;
}
//カラムが開くパスとして受け入れられるか。空文字か、https://x.com の中に収まる "/" 始まりのパスだけを受け入れる
//カラムの iframe は "https://x.com" + パス を開くため、"@example.com/" や "//example.com" を通すと別のサイトを開きうる
function is_safe_column_path(path){
    if(path === "") return true;
    if(typeof path !== "string" || !path.startsWith("/")) return false;
    try{
        //副見出しの戻るボタンなどはパスを URL として解決するため、"//" 始まりや、解釈時に消える制御文字を挟んだものも別のサイトとして弾く
        return new URL(path, "https://x.com").origin === "https://x.com";
    }catch(error){
        return false;
    }
}
//ファイルのカラム 1 件が、保存形式のカラムとして読める形か
function is_valid_profile_file_column(column){
    if(!is_plain_object(column) || !PROFILE_FILE_COLUMN_TYPES.includes(column.type)) return false;
    const column_title = column.column_save_title ?? "";
    return typeof column_title === "string" && is_safe_column_path(column.column_save_path);
}
function is_plain_object(value){
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
//ファイルの中身を検証し、プロファイル 1 件を取り出す
//file_text: ファイルの中身、supported_schema_version: この拡張が扱える settings_schema_version の上限
//戻り値: 成功なら {profile, error_message_name: null}、失敗なら {profile: null, error_message_name: 表示するメッセージの名前}
//  msg_profile_import_newer_file   format_version か settings_schema_version が、この拡張の扱える版より新しい
//  msg_profile_import_invalid_file それ以外の不正 (JSON でない・format が違う・カラムの形か種別が違う・受け入れられないパスがある)
//取り出したプロファイルの設定値の範囲は検証しない (呼び出し側が normalize_profile_store に通す)
function parse_profile_file_text(file_text, supported_schema_version){
    const invalid_result = {profile: null, error_message_name: "msg_profile_import_invalid_file"};
    const newer_result = {profile: null, error_message_name: "msg_profile_import_newer_file"};
    let file_data;
    try{
        file_data = JSON.parse(file_text);
    }catch(error){
        return invalid_result;
    }
    if(!is_plain_object(file_data) || file_data.format !== PROFILE_FILE_FORMAT) return invalid_result;
    if(!Number.isInteger(file_data.format_version) || file_data.format_version < 1) return invalid_result;
    if(file_data.format_version > PROFILE_FILE_FORMAT_VERSION) return newer_result;

    const profile = file_data.profile;
    if(!is_plain_object(profile) || !Number.isInteger(profile.settings_schema_version)) return invalid_result;
    if(profile.settings_schema_version > supported_schema_version) return newer_result;
    if(!is_plain_object(profile.global_settings)) return invalid_result;
    if(!Array.isArray(profile.profile) || !profile.profile.every(is_valid_profile_file_column)) return invalid_result;

    return {
        profile: {
            name: typeof profile.name === "string" ? profile.name : "user_profile",
            profile: profile.profile,
            settings_schema_version: profile.settings_schema_version,
            global_settings: profile.global_settings,
        },
        error_message_name: null,
    };
}
