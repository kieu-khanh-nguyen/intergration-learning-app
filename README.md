# ShadowTube — Extension cho YouTube

## Cập nhật v1.10.0 — tối ưu nội bộ & sửa lỗi (2026-12-15)

- **Sửa "Tra nhanh" chết trắng khi có mạng** (v1.9.1): `doLookup` trước đây một điểm hỏng là cả chuỗi hỏng
  (Google Translate trả 403/429 → mất luôn cả IPA offline). Giờ từng giai đoạn tự bảo vệ: hỏng dịch vẫn
  hiện IPA US/UK + định nghĩa, kèm dòng báo lỗi thật (HTTP status) thay vì câu chung chung.
- **content.js dùng chung `ipa.js` (STIpa)** — nạp qua manifest thay vì nhân bản 3 hàm `loadIpaDict/
  lookupIpaWord/ipaForText`. Một nguồn IPA duy nhất cho cả 3 tool.
- **Dịch trong panel YouTube đi qua background** (message `TRANSLATE`): có host permission + timeout 8s,
  hết phụ thuộc CORS của trang YouTube; `translateCache` giới hạn 500 mục (LRU) — video dài không tràn RAM.
- **Gộp `ttsFetch`/`ttsDownload`** thành một `ttsRequest` trong background.js.
- **Từ điển IPA UK chỉ tải khi tra tiếng Anh** (trước đây tải cả 2 bản mỗi lượt lookup — tốn vài MB mỗi khi
  service worker khởi động lại).
- **Bật đúng cầu nối `window.STTts`**: tts-para.js từng kỳ vọng hook này nhưng không file nào định nghĩa,
  nên nút ▶/🔁/⬇ luôn tạo audio riêng lẻ thay vì dùng lại file nghe bước ③. Giờ `practice.js` định nghĩa
  `STTts` (`rangeFor/playRange/exportRange/stop/setRate…`): phát/lặp đoạn bám sóng âm, tô vàng câu đang đọc,
  tải WAV cắt từ file nghe (dùng lại `pcmToWav`). tts.js gắn `kind/idx` cho từng câu để tua chính xác.
- **Tô từ đang đọc trong đoạn (STWords)**: trước đây gọi `STWords` không tồn tại nên không bao giờ chạy;
  giờ tự tính bằng CSS Custom Highlight (ước lượng theo ký tự), không chèn span vào DOM nên không ảnh hưởng
  khi sửa chữ.
- **Gỡ `para.js` khỏi reader.html** — hệ nút ▶/⟳ + thanh điều khiển bị trùng chồng với tts-para.js (v2);
  chỉ giữ một hệ duy nhất.


## Cập nhật — Tra từ /IPA/ · loại từ · nghĩa ngay trong Script YouTube + IPA transcript (v1.9.0)

- **Bôi đen MỘT từ** trong danh sách script (double-click) → hộp **🔤 Tra từ** hiện ngay:
  **từ · /IPA US/ /IPA UK/** (tra offline từ `ipa-en.json` / `ipa-en-uk.json`) với nút 🔊 đọc
  giọng Mỹ / Anh, **nghĩa chính** (có nút 🔊 đọc bản dịch tiếng Việt), **nghĩa theo loại từ**
  (`verb · động từ`, `noun · danh từ`...) và **định nghĩa Anh → Việt** kèm ví dụ. Nguồn dữ liệu
  dùng chung với tool Tra nhanh (Google Translate `dt=bd` + dictionaryapi.dev), nên kết quả
  giống hệt tra nhanh trên mọi trang. Bôi đen nhiều từ / cả câu → vẫn dịch câu + IPA cả câu.
- **Menu chuột phải** trong script thêm mục **🔤 Tra từ "..."** — tra bất kỳ phần bôi đen nào
  (EN → VI hoặc VI → EN đều tự nhận chiều).
- **Nút 🔤 IPA** trên dòng gợi ý của panel Script: bật để hiện **/IPA (US)/ dưới mỗi đoạn
  transcript** (tra offline, tức thì, tái áp dụng sau khi merge/split câu).
- Không bỏ / thay đổi tính năng nào khác.

Bản extension hoá từ script gốc của bạn: loop theo câu, dịch transcript, tách/ghép câu,
menu chuột phải, dịch nhanh đoạn bôi đen — y nguyên tính năng cũ.

## Cập nhật — Tra nhanh dùng được trong trang "Script từ báo" (v1.5.1)

Trang đọc báo là trang nội bộ của extension nên không chèn script từ ngoài vào được. Giờ `lookup.js` được nạp thẳng
vào `reader.html` và **tự bật sẵn**: bôi đen từ / câu trong bài là hiện nghĩa, IPA US/UK, loại từ, định nghĩa Anh–Việt,
Việt–Anh như trên mọi trang khác. Có nút **🔎 Tra nhanh: BẬT/TẮT** trên thanh công cụ (Alt+Shift+D cũng bật/tắt được).

## Cập nhật — Tra nhanh có nghĩa, IPA US/UK, loại từ, định nghĩa Anh–Việt / Việt–Anh (v1.5.0)

Bôi đen **một từ** (hoặc cụm ngắn ≤ 3 từ) khi bật Tra nhanh sẽ ra:
- **IPA 🇺🇸 US và 🇬🇧 UK** (tra offline từ `ipa-en.json` và `ipa-en-uk.json` mới, chuẩn RP) + nút 🔊 đọc giọng Mỹ / Anh.
- **Nghĩa** theo từng **loại từ** (noun · danh từ, verb · động từ...).
- **Định nghĩa tiếng Anh + bản dịch tiếng Việt** cho từng loại từ, kèm câu ví dụ.
- **Hai chiều tự nhận diện:** chữ tiếng Anh → nghĩa tiếng Việt (EN → VI); chữ tiếng Việt → các từ tiếng Anh tương ứng,
  mỗi từ có IPA US/UK và định nghĩa Anh–Việt (VI → EN). Tiêu đề hộp hiện chiều đang tra.
- Đoạn/câu dài: dịch cả câu + IPA US/UK của cả câu (nếu là tiếng Anh).

Nguồn: Google Translate (nghĩa + loại từ), dictionaryapi.dev (định nghĩa tiếng Anh; cần mạng), từ điển IPA offline.
Giới hạn: từ điển UK có ~65k từ (ít hơn US ~126k) nên từ hiếm có thể hiện "—" ở dòng UK; từ chia dạng (went, children...)
có thể không có định nghĩa tiếng Anh, khi đó vẫn hiện nghĩa + IPA. Extension xin thêm quyền `api.dictionaryapi.dev`
(Chrome có thể hỏi lại quyền khi bạn reload bản mới).

## Cập nhật — resize panel Script, chọn A–B trên sóng âm, script rõ hơn (v1.4.0)

- **Resize tùy ý:** kéo bất kỳ cạnh / góc nào của cửa sổ để đổi kích thước. Panel **Script** có thanh
  kéo (hàng chấm) ở đáy danh sách để đổi chiều cao riêng (bấm đúp để về chế độ tự co giãn); panel
  **Sóng âm** cũng có thanh kéo riêng. Nội dung mỗi panel nằm gọn trong panel, không còn đè lên panel
  khác (danh sách tự cuộn bên trong chứ không cuộn cả cửa sổ/trang nữa).
- **Sóng âm — chọn A–B:** nút *A ◂ đặt* / *đặt ▸ B* lấy đúng vị trí đang phát; *⟳ Loop A–B*; *✕* xoá.
  **Kéo chuột trên sóng** để chọn vùng loop (thả ra là tự loop); **kéo cờ A / B** để chỉnh điểm.
  Mặc định bắt dính vào đầu/cuối câu gần nhất, giữ **Alt** để tắt bắt dính. Shift+click = A, Ctrl+click = B.
- **Script dễ đọc hơn:** chữ 14px, mỗi đoạn có đường kẻ + nền xen kẽ, timestamp dạng nhãn, hàng đầu/cuối
  vùng loop có nhãn **A** / **B**, câu đang phát nền xanh + vạch đậm, bản dịch có khung riêng.
- **Tương phản vùng được chọn:** vùng loop nền vàng đậm chữ đen; chữ bôi đen và từ đang đọc dùng nền xanh
  đậm chữ trắng; chữ nhỏ (gợi ý, nhãn, tóm tắt) đậm và to hơn.

## Cập nhật — 3 tool trong một extension (v1.3.0)

Bấm icon ShadowTube trên toolbar để mở menu 3 tool:

1. **🔎 Tra nhanh (Lookup)** — bật lên rồi bôi đen chữ trên *bất kỳ trang nào* → hộp nhỏ kiểu XP
   hiện IPA (tiếng Anh, tra offline từ `ipa-en.json`) + bản dịch (đổi ngôn ngữ ngay trong hộp).
   Icon hiện nhãn "ON" khi đang bật. *Ghi chú: mình dựng tool này theo suy đoán từ các phần đã có
   (IPA + dịch nhanh) — nếu "tool lookup" của bạn là thứ khác, gửi mô tả/code để mình thay.*
2. **▶ Script YouTube** — panel loop / sóng âm / script / dịch / copy như bản trước (chỉ dùng trên
   trang video `youtube.com/watch`).
3. **📰 Script từ báo** — chuyển từ bookmarklet cũ: trích tiêu đề, tác giả, ngày, mô tả và nội dung
   bài (giữ nguyên thuật toán chọn vùng nội dung, bỏ caption/quảng cáo/bài liên quan...) rồi mở
   trang đọc riêng với nút **Copy all** (y như bookmarklet), **Copy nội dung**, và **Bảng + IPA**
   (mỗi đoạn một dòng, dán thẳng vào Excel/Sheets/Word). Nội dung sửa trực tiếp được trước khi copy.

**Phím tắt** (đổi tại `chrome://extensions/shortcuts`): Alt+Shift+M mở menu · Alt+Shift+S panel
YouTube · Alt+Shift+D bật/tắt Tra nhanh · Alt+Shift+N trích bài báo.

Extension dùng quyền `activeTab`: tool chỉ chạy trên tab bạn đang bấm, không tự đọc mọi trang.
Không chạy được trên trang hệ thống của Chrome (chrome://, Web Store).

## Cập nhật — giao diện Windows XP, panel thu/phóng, sóng âm (v1.2.0)

- **Giao diện kiểu Windows XP:** nền trắng, chữ đen, thanh tiêu đề xanh Luna, nút/menu/hộp thoại
  kiểu XP.
- **Mỗi chức năng là một panel riêng:** *Sóng âm*, *Loop & tốc độ*, *Script*, *Dịch*, *Sao chép*.
  Bấm vào thanh tiêu đề panel (ô [−]/[+]) để thu gọn / mở rộng. Panel thu gọn vẫn hiện tóm tắt
  (ví dụ `0:05 → 0:10 · ×1`). Mặc định *Dịch* và *Sao chép* thu gọn; trạng thái được nhớ.
- **Cửa sổ chủ động tùy chỉnh:** kéo thanh tiêu đề để di chuyển, kéo góc dưới phải để đổi kích
  thước, nút `_` hoặc bấm đúp thanh tiêu đề để thu cả cửa sổ lại. Panel Sóng âm có thể kéo góc
  dưới phải để đổi chiều cao. Vị trí/kích thước cũng được nhớ.
- **Panel Sóng âm:** vẽ sóng âm của video quanh vị trí đang phát, có ranh giới + chữ đầu từng câu,
  khoảng loop tô vàng, đầu phát đỏ. Click = tua · Shift+click = đặt BẮT ĐẦU · Ctrl+click = đặt
  KẾT THÚC · lăn chuột = thu/phóng · nút "Khớp loop/câu" tự khớp khung nhìn.
  **Lưu ý, nói thật:** sóng âm được *ghi lại khi video phát* (đọc qua Web Audio), nên đoạn chưa
  phát hiện đường chấm; đã phát một lần thì còn nguyên khi tua/loop lại. Nếu trình duyệt chặn
  Web Audio, panel hiện "Click vào panel để bật sóng âm" (extension chưa gắn vào video nên video
  không bị mất tiếng).

## Cập nhật — Copy nhanh script (v1.1.0)

Hàng nút mới nằm ngay dưới dòng đếm số đoạn:

- **📋 Copy script** — copy thuần, mỗi đoạn một dòng, **không timestamp**.
- **📋 Bảng + IPA** — copy dạng bảng 2 cột `Script | IPA`. Dán thẳng vào Excel / Google Sheets /
  Word / Google Docs sẽ ra bảng đúng cột (clipboard chứa cả dạng TSV lẫn HTML table).
- **Phạm vi:** nếu đã đặt BẮT ĐẦU + KẾT THÚC thì chỉ copy các đoạn trong khoảng loop; nếu chưa
  thì copy toàn bộ transcript. Dòng chữ nhỏ bên phải nút cho biết đang copy bao nhiêu đoạn.
- **IPA** tra từ file `ipa-en.json` đi kèm (từ điển tiếng Anh Mỹ, ~126k từ, từ dự án open-dict-data/ipa-dict),
  chạy offline, không gọi mạng. Giới hạn: chỉ tiếng Anh; từ không có trong từ điển (tên riêng
  lạ, số, từ viết tắt) được giữ nguyên chữ gốc và nút sẽ báo "N từ thiếu IPA".
  IPA tra theo từng từ đứng riêng nên không có hiện tượng nối âm/nuốt âm của câu nói thật.

## Cập nhật — đồng bộ từng từ chính xác, hết lệch (2026-07-20)

Trước đây, khi có caption gốc (ASR) để đối chiếu, code giả định "từ thứ i trong transcript
hiển thị = từ thứ i trong caption gốc" — hễ hai bên tách từ không khớp y hệt nhau (khác dấu
câu, transcript bị sửa tay, ASR bỏ sót một từ đệm...) thì mọi từ *sau* chỗ lệch đó bị dịch
thời gian sai theo, càng về cuối đoạn càng lệch xa giọng đọc thật — đúng triệu chứng "không
khớp giữa video và script".

Đã thay bằng thuật toán **canh hàng (alignment)** đúng nghĩa giữa hai chuỗi từ (khớp từng cặp
từ giống nhau theo đúng thứ tự, kiểu LCS — longest common subsequence) thay vì so theo vị trí:
- Từ nào canh khớp được → lấy đúng mốc thời gian thật từ caption gốc.
- Từ nào không khớp (transcript có từ thừa, hoặc caption có từ mà transcript không ghi) → suy
  nội suy (interpolate) từ 2 từ khớp gần nhất hai bên, thay vì làm lệch cả các từ phía sau.
- Dòng đếm số đoạn giờ hiện tỉ lệ thật, ví dụ "⚡ 812/850 khớp từng từ" — biết chính xác bao
  nhiêu đoạn đang dùng mốc thật, bao nhiêu đoạn vẫn phải ước lượng (thường là do video không
  có phụ đề tự động ASR, hoặc không có mốc theo từng từ) — hover vào dòng đó để xem giải thích.
- Merge/tách câu giờ cũng tự canh lại từng từ ngay (dùng lại caption đã tải, không gọi mạng
  lại) thay vì đoạn mới merge/tách phải chịu ước lượng vĩnh viễn.

**Giới hạn còn lại, nói thật:** nếu video không có phụ đề tự động (chỉ có phụ đề người tạo
thủ công) thì caption gốc thường không có mốc theo từng từ — lúc đó vẫn phải ước lượng tốc độ
đọc đều như cũ, không có gì để canh. Và nếu transcript bạn đang xem khác ngôn ngữ với audio
gốc (ví dụ video tiếng Anh nhưng transcript hiện tiếng Việt do dịch), canh từ theo văn bản sẽ
không khớp được gì — mốc CÂU (start/end cả đoạn) vẫn được chỉnh theo caption, nhưng mốc TỪNG
TỪ trong trường hợp này sẽ rơi về ước lượng, vì hai bên vốn không cùng từ để so.

## Cập nhật — sửa lỗi "không hiệu quả" (2026-07-19)

Sau khi rà lại toàn bộ code (chưa có báo lỗi cụ thể từ bạn), mình tìm và sửa những chỗ sau:

1. **Sửa crash thật sự (đã xác nhận qua đọc code):** nếu bạn đóng panel (bấm ✕) đúng lúc
   "Dịch tất cả" hoặc bước đồng bộ caption chính xác đang chạy dở, `updateControls()` /
   `updateCount()` sẽ bị gọi trên `panel` đã `null` → lỗi `TypeError` trong console. Đã thêm
   guard `if (!panel) return;` ở cả hai hàm.
2. **Tự nạp lại transcript khi chuyển video:** trước đây nếu bạn bấm sang video khác trong
   khi panel đang mở (không load lại trang, do YouTube là SPA), panel bị đứng lại với dữ liệu
   video cũ — phải tắt/mở lại thủ công. Giờ ShadowTube tự nghe sự kiện `yt-navigate-finish`
   của YouTube và tự làm lại (đóng rồi mở lại panel) khoảng nửa giây sau khi bạn chuyển video.
3. **Log chẩn đoán trong Console (F12):** bước tìm nút "Show transcript" và bước đọc danh
   sách đoạn transcript giờ đều in log `[ShadowTube] ...` — mở DevTools Console trên tab
   YouTube để thấy chính xác nó dừng ở bước nào nếu vẫn không chạy.
4. **Mở rộng cách tìm nút "Show transcript":** bản cũ chỉ khớp chữ tiếng Anh
   ("transcript"/"show transcript"), nên nếu giao diện YouTube của bạn là tiếng Việt thì có
   thể không tìm thấy nút này (phải rơi vào cách tìm theo cấu trúc DOM ở bước sau, vẫn hoạt
   động độc lập với ngôn ngữ). Đã thêm vài biến thể tiếng Việt — nhưng đây là đoán dựa trên
   kinh nghiệm chung, **chưa kiểm chứng trên YouTube tiếng Việt thật**, nên nếu vẫn không tìm
   thấy, hãy xem log Console rồi báo lại đúng dòng chữ trên nút đó để mình sửa chính xác.

Nếu ShadowTube vẫn không chạy sau bản này, thứ hữu ích nhất bạn có thể gửi lại là nội dung
log trong Console (F12 → tab Console) ngay sau khi bấm icon ShadowTube — nó sẽ chỉ ra chính
xác bước nào thất bại thay vì phải đoán tiếp.

## Đã tối ưu gì để đỡ lag?

Script gốc gọi lại `render()` (vẽ lại **toàn bộ** danh sách transcript + gắn lại
4 listener / dòng) mỗi khi bạn bấm BẮT ĐẦU, KẾT THÚC, đổi tốc độ, đổi ngôn ngữ... Với
video dài cả nghìn dòng transcript, một cú click là hàng nghìn closure bị tạo lại — đây
là nguồn lag chính. Ngoài ra có một `setInterval` chạy mỗi 300ms vĩnh viễn (cả khi video
đang pause) để dò câu đang phát bằng `querySelector` + duyệt tuyến tính toàn bộ mảng.

Bản này sửa 3 chỗ đó:

1. **Không vẽ lại danh sách khi không cần.** Danh sách transcript chỉ được dựng lại khi
   bạn merge/split câu hoặc mở lại transcript lần đầu. Các hành động khác (đánh dấu loop,
   đổi tốc độ, bật/tắt dịch...) chỉ `classList.toggle` trên đúng phần tử cần đổi.
2. **1 listener dùng chung cho cả danh sách** (event delegation) thay vì gắn riêng từng
   dòng — số lượng listener không còn tăng theo độ dài video.
3. **Theo dõi câu đang phát bằng event `timeupdate`/`seeked` của video** (tìm bằng binary
   search) thay vì `setInterval` chạy vô tận — tự động không tốn CPU khi video đang pause.

Hiệu ứng hover của từng dòng cũng chuyển từ JS sang CSS `:hover` cho nhẹ hơn.

## Đồng bộ script ↔ giọng nói (mới)

Transcript panel của YouTube chỉ cho biết **thời điểm bắt đầu** mỗi dòng — code phải đoán thời điểm kết thúc bằng "thời điểm bắt đầu của dòng kế tiếp", nên một dòng dễ bị tính dư khoảng lặng phía sau, khiến loop và phần highlight "đang đọc câu này" lệch khỏi giọng đọc thật — đúng kiểu "phân mảnh cứng theo time" bạn gặp.

Bản này thêm 2 lớp cải thiện, **không đổi nội dung chữ đang hiển thị**, chỉ chỉnh phần thời gian:

1. **Highlight theo từng từ (luôn chạy):** mỗi dòng giờ chia thành các từ riêng, từ đang đọc sáng lên theo ước lượng tốc độ đọc đều trong khoảng `start–end` của dòng — mượt hơn hẳn so với việc cả dòng sáng lên một khối trong vài giây.
2. **Đọc thời gian thật từ caption track (best-effort):** khi mở panel, extension thử đọc danh sách caption track của video (qua player API ở "world" chính của trang) và tải dữ liệu caption gốc (`fmt=json3`) để lấy đúng **thời lượng thật** của mỗi câu; nếu video có phụ đề tự động (ASR) thì lấy luôn **offset theo từng từ** — khi đó highlight từng từ bám sát giọng đọc gần như chính xác, không còn là ước lượng.

Nếu bước 2 thành công, dòng đếm số đoạn sẽ hiện thêm "⚡ đồng bộ chính xác". Nếu thất bại (video không lấy được caption track, định dạng đổi khác...), extension tự rơi về cách ước lượng ở bước 1 — không vỡ gì, chỉ kém chính xác hơn. Mình không test trực tiếp được với YouTube thật trong môi trường này, nếu sau khi cập nhật mà timing vẫn lệch nhiều, báo lại để chỉnh tiếp.

## Cách cài (chế độ Developer / load unpacked)

1. Tải/giải nén thư mục `shadowtube-extension` này về máy.
2. Mở Chrome, vào `chrome://extensions`.
3. Bật **Developer mode** (góc trên phải).
4. Bấm **Load unpacked**, chọn thư mục `shadowtube-extension`.
5. Mở một video YouTube bất kỳ, bấm icon ShadowTube → **Script YouTube** (hoặc phím tắt
   **Alt+Shift+S**) để bật/tắt panel.

> Lần đầu chạy trên một video, extension sẽ tự mở phần Transcript của YouTube để đọc dữ
> liệu — quá trình này có thể mất vài giây.

## Phím tắt

- **Alt+Shift+S**: bật/tắt panel YouTube (đổi tại `chrome://extensions/shortcuts` nếu trùng phím
  với extension khác). Xem thêm phím tắt của 2 tool còn lại ở mục v1.3.0.

## Lưu ý

- Ngôn ngữ dịch và tốc độ phát được nhớ lại (qua `chrome.storage`) cho lần mở tiếp theo.
- Vì YouTube là single-page app, ShadowTube giờ tự nhận biết khi bạn chuyển sang video khác
  trong lúc panel đang mở và tự nạp lại transcript (không cần tắt/mở panel thủ công nữa) —
  có thể mất khoảng nửa giây sau khi video mới bắt đầu tải.
- Bản dịch dùng endpoint dịch công khai của Google Translate (`translate.googleapis.com`),
  giống bản gốc — không cần API key.

## Cấu trúc file

```
manifest.json   – khai báo extension (MV3)
background.js   – điều phối 3 tool (popup / phím tắt), tra nhanh, caption YouTube
popup.html/.css/.js – menu 3 tool khi bấm icon
lookup.js       – tool Tra nhanh (chèn vào trang khi bật)
extract-article.js, reader.html/.css/.js – tool Script từ báo
ipa.js          – tra IPA dùng chung
content.js      – toàn bộ logic (transcript, loop, dịch, merge/split...)
style.css       – giao diện panel kiểu Windows XP (inject kèm content script)
icons/          – icon toolbar
ipa-en.json     – từ điển IPA tiếng Anh (cho nút "Bảng + IPA")
```
