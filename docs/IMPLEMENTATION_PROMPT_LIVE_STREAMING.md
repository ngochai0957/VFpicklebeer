# IMPLEMENTATION PROMPT (UPDATED FOR CURRENT CODEBASE)
# Mobile Live Streaming + Match Recording
## VACIF PickleBeer Tournament Management System

---

## 1. ROLE & OBJECTIVE

Bạn là Senior Full-stack Engineer, Solution Architect và UI/UX Engineer.

Nhiệm vụ: Mở rộng hệ thống **VACIF PickleBeer Team League** hiện tại (Static Vanilla JS ES Modules trên Cloudflare Pages + Supabase PostgreSQL/Auth/Realtime) để bổ sung tính năng **Mobile Live Streaming + Match Recording**.

### Mục tiêu vận hành thực tế

- Giải đấu có **2 sân thi đấu đồng thời** (`Court 01`, `Court 02`, có thể mở rộng `Court 03+`).
- **4 thiết bị truy cập quyền Admin cùng lúc**:
  - **2 máy quay (Mobile Camera Publishers)**: Đặt cố định trên tripod ở Court 01 và Court 02. Luồng thao tác cực kỳ đơn giản: **Mở web → Chọn sân/trận → Bấm LIVE là xong**.
  - **2 máy nhập điểm (Admin Scorekeepers)**: Trọng tài/Admin cầm tay nhập điểm realtime cho từng sân, tách biệt với máy quay để không làm rung camera và không ghi đè dữ liệu lẫn nhau.
- **2 màn hình TV cố định**:
  - `#tv/court/01` (hoặc `?tv=1&court=01`) chỉ hiển thị video livestream + tỷ số của **Court 01**.
  - `#tv/court/02` (hoặc `?tv=1&court=02`) chỉ hiển thị video livestream + tỷ số của **Court 02**.
- **Ghi hình & Xem lại**:
  - Tự động ghi hình (LiveKit Egress → Cloudflare R2/S3) khi bấm LIVE.
  - Khi kết thúc livestream / trận đấu, dừng Egress và chờ webhook xác nhận hoàn tất (`ready`) trước khi cho phép xem lại trong **Chi tiết trận đấu** (`renderSubMatchHistoryModal` / `renderTeamMatchDetailModal`).

---

## 2. ARCHITECTURE ALIGNMENT (KHỚP VỚI SOURCE CODE HIỆN TẠI)

- **Frontend**: Giữ nguyên Vanilla JS ES Modules (`index.html`, `js/app.js`, `js/store.js`, `js/ui-admin.js`, `js/ui-public.js`, `css/styles.css`), không thêm bundler/framework.
- **Routing**: Dùng Hash Routing (`#admin/live`, `#admin/live/controller/:matchId`, `#tv/court/01`, `#tv/court/02`) và hỗ trợ query param (`?tv=1&court=01`) để tương thích 100% với static hosting Cloudflare Pages.
- **Backend API**: Dùng **Supabase Edge Functions** (`livekit-token`, `livekit-stream`, `livekit-webhook`) thay cho Express/REST API riêng.
- **Database**: Tái sử dụng `tournaments`, `teams`, `team_pairs`, `team_matches`, `sub_matches` (điểm từng set giữ nguyên trong `sub_matches.sets` JSONB, không tạo bảng `MatchSets` trùng lặp). Chỉ bổ sung:
  - `courts`: Chuẩn hóa danh sách sân (`01`, `02`, ...).
  - `match_streams`: Quản lý phiên live độc lập theo `court_id` + `team_match_id` + `sub_match_id`, mỗi phiên có `room_name` riêng biệt.
  - `match_recordings`: Quản lý video recording gắn `team_match_id`, `sub_match_id`, `stream_id`, chỉ chuyển `ready` khi webhook xác nhận.
  - `stream_events`: Lưu audit log sự kiện stream/recording.
- **Realtime**: Bật `supabase_realtime` cho `courts`, `match_streams`, `match_recordings` bên cạnh các bảng hiện có.

---

## 3. FLOWS CHÍNH

1. **Camera Phone (Admin 1 & 2)**:
   - Đăng nhập Admin → Vào `#admin/live` hoặc mở thẳng `#admin/live/controller/:matchId`.
   - Chọn sân & trận → Bật camera preview (`getUserMedia` ưu tiên camera sau `environment`, `1280x720@30fps`, hỗ trợ đổi camera trước/sau, tắt/bật mic, giữ sáng màn hình bằng Wake Lock API).
   - Bấm **BẮT ĐẦU LIVE** → Gọi `livekit-stream` (`create` + `start`) & `livekit-token` (`publisher`) → Publish WebRTC vào room riêng của trận + tự động bắt đầu LiveKit Egress.
   - Bấm **KẾT THÚC LIVE** → Gọi `livekit-stream` (`stop`) → Dừng phòng & dừng Egress → Chuyển recording sang `processing` → Webhook báo `ready` khi file MP4 sẵn sàng.
2. **Scorekeeper Phone (Admin 3 & 4)**:
   - Đăng nhập Admin → Vào `#admin/scores` → Cập nhật điểm từng set/rally cho `sub_matches` của sân mình.
   - Supabase Realtime đẩy điểm tức thì lên TV của sân tương ứng và Match Detail.
3. **Fixed TV (`/index.html#tv/court/01`, `#tv/court/02`)**:
   - Không cần đăng nhập nếu stream `is_public = true`.
   - Lọc đúng `court_id`, tự động lấy `viewer` token cho `room_name` của sân đó, tự động reconnect khi rớt mạng hoặc khi có trận mới lên sóng.
4. **Match Detail Replay**:
   - Trong modal chi tiết lượt đấu & chi tiết trận cặp (`ui-public.js`), hiển thị danh sách video recording theo trạng thái (`recording`, `processing`, `ready`, `failed`) và trình phát `<video controls playsinline>` khi `ready`.
