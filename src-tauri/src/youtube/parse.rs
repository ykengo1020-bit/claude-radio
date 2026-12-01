//! YouTube の URL・ID・@ハンドルの解析と、ISO 8601 期間・RSS の解析。

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Parsed {
    Video { id: String, playlist: Option<String> },
    Playlist(String),
    Channel(String),
    Handle(String),
    /// /c/名前 や /user/名前（検索で解決する）
    CustomName(String),
    /// URL でも ID でもない → キーワード検索
    Search(String),
}

fn is_id_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

pub fn is_video_id(s: &str) -> bool {
    s.len() == 11 && s.chars().all(is_id_char)
}

pub fn is_channel_id(s: &str) -> bool {
    s.len() == 24 && s.starts_with("UC") && s.chars().all(is_id_char)
}

fn is_playlist_id(s: &str) -> bool {
    s.len() >= 13
        && s.chars().all(is_id_char)
        && ["PL", "OL", "UU", "FL", "RD", "LL"].iter().any(|p| s.starts_with(p))
}

fn query_param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        (k == name && !v.is_empty()).then_some(v)
    })
}

/// 入力文字列を解析する。
pub fn parse_input(input: &str) -> Parsed {
    let s = input.trim();
    if s.is_empty() {
        return Parsed::Search(String::new());
    }
    if let Some(h) = s.strip_prefix('@') {
        if !h.is_empty() && h.chars().all(|c| is_id_char(c) || c == '.') {
            return Parsed::Handle(h.to_string());
        }
    }
    if is_channel_id(s) {
        return Parsed::Channel(s.to_string());
    }
    if is_video_id(s) && s.chars().any(|c| c.is_ascii_digit() || c == '_' || c == '-' || c.is_ascii_uppercase()) {
        return Parsed::Video { id: s.to_string(), playlist: None };
    }
    if is_playlist_id(s) && !s.contains(' ') && s.len() > 16 {
        return Parsed::Playlist(s.to_string());
    }

    // URL として解析
    let lower = s.to_lowercase();
    let without_scheme = lower
        .strip_prefix("https://")
        .or_else(|| lower.strip_prefix("http://"))
        .unwrap_or(&lower);
    let offset = s.len() - without_scheme.len();
    let rest = &s[offset..];
    let (host, path_query) = rest.split_once('/').unwrap_or((rest, ""));
    let host = host.to_lowercase();
    let host = host.strip_prefix("www.").or_else(|| host.strip_prefix("m.")).unwrap_or(&host);
    let (path, query) = path_query.split_once('?').unwrap_or((path_query, ""));
    let query = query.split('#').next().unwrap_or("");
    let segs: Vec<&str> = path.split('/').filter(|x| !x.is_empty()).collect();

    match host {
        "youtu.be" => {
            if let Some(id) = segs.first().filter(|x| is_video_id(x)) {
                return Parsed::Video { id: id.to_string(), playlist: query_param(query, "list").map(String::from) };
            }
        }
        "youtube.com" | "music.youtube.com" | "youtube-nocookie.com" => {
            let list = query_param(query, "list").filter(|l| is_playlist_id(l)).map(String::from);
            match segs.as_slice() {
                ["watch", ..] => {
                    if let Some(v) = query_param(query, "v").filter(|v| is_video_id(v)) {
                        return Parsed::Video { id: v.to_string(), playlist: list };
                    }
                }
                ["shorts" | "live" | "embed" | "v", id, ..] if is_video_id(id) => {
                    return Parsed::Video { id: id.to_string(), playlist: list };
                }
                ["playlist", ..] => {
                    if let Some(l) = list {
                        return Parsed::Playlist(l);
                    }
                }
                ["channel", id, ..] if is_channel_id(id) => return Parsed::Channel(id.to_string()),
                ["c" | "user", name, ..] => return Parsed::CustomName(name.to_string()),
                [first, ..] if first.starts_with('@') && first.len() > 1 => {
                    return Parsed::Handle(first[1..].to_string());
                }
                _ => {}
            }
        }
        _ => {}
    }
    Parsed::Search(s.to_string())
}

/// "PT1H2M3S" → 3723 秒。"P0D"（ライブ）は None
pub fn iso_duration_secs(s: &str) -> Option<i64> {
    let s = s.strip_prefix('P')?;
    let (days, time) = s.split_once('T').unwrap_or((s, ""));
    let mut total: i64 = 0;
    let mut num = String::new();
    for c in days.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            let n: i64 = num.parse().ok()?;
            num.clear();
            total += match c {
                'D' => n * 86400,
                'W' => n * 7 * 86400,
                _ => 0,
            };
        }
    }
    for c in time.chars() {
        if c.is_ascii_digit() || c == '.' {
            num.push(c);
        } else {
            let n: f64 = num.parse().ok()?;
            num.clear();
            total += match c {
                'H' => (n * 3600.0) as i64,
                'M' => (n * 60.0) as i64,
                'S' => n as i64,
                _ => 0,
            };
        }
    }
    (total > 0).then_some(total)
}

#[derive(Debug, Clone, PartialEq)]
pub struct FeedEntry {
    pub video_id: String,
    pub title: String,
    pub published: String,
    pub channel_title: String,
    pub thumbnail_url: String,
}

fn between<'a>(s: &'a str, start: &str, end: &str) -> Option<&'a str> {
    let i = s.find(start)? + start.len();
    let j = s[i..].find(end)? + i;
    Some(&s[i..j])
}

fn unescape_xml(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// チャンネルの RSS（/feeds/videos.xml）を解析する
pub fn parse_feed(xml: &str) -> Vec<FeedEntry> {
    let channel_title = between(xml, "<title>", "</title>").map(unescape_xml).unwrap_or_default();
    xml.split("<entry>")
        .skip(1)
        .filter_map(|e| {
            let video_id = between(e, "<yt:videoId>", "</yt:videoId>")?.trim().to_string();
            if !is_video_id(&video_id) {
                return None;
            }
            Some(FeedEntry {
                title: between(e, "<title>", "</title>").map(unescape_xml).unwrap_or_default(),
                published: between(e, "<published>", "</published>").unwrap_or_default().to_string(),
                thumbnail_url: format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"),
                channel_title: channel_title.clone(),
                video_id,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video(id: &str) -> Parsed {
        Parsed::Video { id: id.into(), playlist: None }
    }

    #[test]
    fn parses_video_urls() {
        assert_eq!(parse_input("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), video("dQw4w9WgXcQ"));
        assert_eq!(parse_input("https://youtu.be/dQw4w9WgXcQ?si=abc"), video("dQw4w9WgXcQ"));
        assert_eq!(parse_input("youtube.com/shorts/dQw4w9WgXcQ"), video("dQw4w9WgXcQ"));
        assert_eq!(parse_input("https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ"), video("dQw4w9WgXcQ"));
        assert_eq!(parse_input("https://music.youtube.com/watch?v=dQw4w9WgXcQ"), video("dQw4w9WgXcQ"));
        assert_eq!(parse_input("https://www.youtube.com/live/dQw4w9WgXcQ"), video("dQw4w9WgXcQ"));
        assert_eq!(parse_input("dQw4w9WgXcQ"), video("dQw4w9WgXcQ"));
        assert_eq!(
            parse_input("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabcdefghijklmnop"),
            Parsed::Video { id: "dQw4w9WgXcQ".into(), playlist: Some("PLabcdefghijklmnop".into()) }
        );
    }

    #[test]
    fn parses_channels_and_playlists() {
        assert_eq!(parse_input("https://www.youtube.com/@HololiveJP"), Parsed::Handle("HololiveJP".into()));
        assert_eq!(parse_input("@hikakintv"), Parsed::Handle("hikakintv".into()));
        assert_eq!(parse_input("https://www.youtube.com/@hikakin/videos"), Parsed::Handle("hikakin".into()));
        assert_eq!(
            parse_input("https://www.youtube.com/channel/UCZf__ehlCEBPop-_sldpBUQ"),
            Parsed::Channel("UCZf__ehlCEBPop-_sldpBUQ".into())
        );
        assert_eq!(parse_input("UCZf__ehlCEBPop-_sldpBUQ"), Parsed::Channel("UCZf__ehlCEBPop-_sldpBUQ".into()));
        assert_eq!(parse_input("https://youtube.com/c/SomeName"), Parsed::CustomName("SomeName".into()));
        assert_eq!(
            parse_input("https://www.youtube.com/playlist?list=PLabcdefghijklmnop"),
            Parsed::Playlist("PLabcdefghijklmnop".into())
        );
    }

    #[test]
    fn falls_back_to_search() {
        assert_eq!(parse_input("Minecraft 雑談"), Parsed::Search("Minecraft 雑談".into()));
        assert_eq!(parse_input("lofi hiphop"), Parsed::Search("lofi hiphop".into()));
        // 11 文字の英単語だけは動画 ID とみなさない
        assert_eq!(parse_input("programming"), Parsed::Search("programming".into()));
        assert_eq!(parse_input("https://example.com/watch?v=dQw4w9WgXcQ"), Parsed::Search("https://example.com/watch?v=dQw4w9WgXcQ".into()));
    }

    #[test]
    fn parses_durations() {
        assert_eq!(iso_duration_secs("PT1H2M3S"), Some(3723));
        assert_eq!(iso_duration_secs("PT4M"), Some(240));
        assert_eq!(iso_duration_secs("PT59S"), Some(59));
        assert_eq!(iso_duration_secs("P1DT1S"), Some(86401));
        assert_eq!(iso_duration_secs("P0D"), None);
        assert_eq!(iso_duration_secs("garbage"), None);
    }

    #[test]
    fn parses_rss_feed() {
        let xml = r#"<feed><title>テスト &amp; チャンネル</title>
<entry><yt:videoId>dQw4w9WgXcQ</yt:videoId><title>動画 &lt;1&gt;</title><published>2026-11-30T10:00:00+00:00</published></entry>
<entry><yt:videoId>bad</yt:videoId><title>x</title></entry>
</feed>"#;
        let e = parse_feed(xml);
        assert_eq!(e.len(), 1);
        assert_eq!(e[0].title, "動画 <1>");
        assert_eq!(e[0].channel_title, "テスト & チャンネル");
    }
}
