# Seller Wallet + Seller tự mua label — Function Description

> **File FE (seller):** `apps/seller/src/components/wallet/wallet-view.tsx`, `apps/seller/src/components/orders/buy-label-dialog.tsx`, `apps/seller/src/components/hub/hub-wallets-view.tsx`
> **File BE:** `apps/api/src/modules/customer-wallet/`, `apps/api/src/modules/seller-shipping/`
> **Route:** `/portal/wallet` (seller) · `/hub/wallets` (admin) · nút "Mua vận đơn" ở `/portal/orders*`
> **API:** `customer/wallet*` · `customer/shipping/*` · `admin/customer-wallets*` · `admin/seller-shipping/*`
> **Plan gốc (đầy đủ quyết định với user 09/09/2026):** `documents/Plans/SellerWallet-LabelPurchase.md`

## 1. Overview

Seller tự mua label VNP cho đơn của mình, trả bằng **ví seller (USD)** — vì giá VNP thật KHÔNG phải giá seller trả. Hai sổ tách bạch:

- **Ví seller** = sổ cái append-only `customer_wallet_transactions` + cache `CustomerEntity.walletBalance`. Ví TỔNG đa mục đích: hôm nay trừ tiền label; `kind='order'` chừa sẵn cho lúc bật thu tiền đơn hàng (hiện push vẫn ghi `customer_payments` `waived` như cũ); mở rộng thêm loại chi phí = thêm kind.
- **Ví công ty** = ví VNP sẵn có (`shipments.shippingCost`/`balanceAfter`) — KHÔNG xây sổ mới. Margin label = `sellerPrice − shippingCost`, xem cột "Thu seller" ở `/adm/shipments`.

Giá bán seller theo **bảng mốc cân** (`Data/shipping_cost.csv`, 71 mốc 50g→10.000g, USD) lưu `system_configs` key `seller_shipping_price_config` — admin upload lại được ở `/hub/wallets`; **mỗi lượt mua snapshot giá** vào `shipments.sellerPrice` nên đổi bảng không sửa lịch sử.

## 2. Luồng hoạt động

### 2.1 Mua label (seller, `BuyLabelDialog`)

1. Nút "Mua vận đơn" hiện ở bảng đơn portal (cột tracking của `order-row.tsx` + thẻ mobile `order-card.tsx`) khi mirror client `canBuyLabelRow()` pass: **CHỈ đơn cod/tiktok** (mọi item), đã push, chưa giữ/hủy, chưa có tracking. Server luôn kiểm lại bằng `checkSellerLabelEligibility()` (`seller-label-eligibility.ts` — hàm thuần + spec). Đơn ĐÃ có tracking thì cột này hiển thị mã tracking (link `tracking.url` nếu có) + **link "Label ↗"** mở PDF `tracking.labelUrl` — cả bảng lẫn thẻ mobile, cả portal seller lẫn `/hub/orders` (cùng component; key i18n `seller:buyLabel.labelLink`).
2. Quote: cân prefill = Σ(weight biến thể × qty); cân quy đổi = Σ(dài×rộng×cao×qty)/6 cm→gram (cộng theo THỂ TÍCH cả nhóm item; **kích thước KHÓA theo biến thể, seller chỉ sửa cân nặng**). Cân tính cước = **max(cân điền, cân quy đổi)**, làm tròn **LÊN** mốc kế; **>10.000g chặn mua** (`over_max_weight`).
3. Xác nhận → `POST customer/shipping/orders/:stagingId/label` với `requestId` sinh 1 lần/lượt mở dialog. Thứ tự tiền theo `ShippingLabelPatterns.md`:
   - **Trừ ví TRƯỚC** (`applyTransaction kind='label'`, fail-closed theo `balance + creditLimit`).
   - Gọi `ShippingVnpService.createShipment()` NGUYÊN BẢN (giữ chỗ `purchasing`, unique index `groupKey`/`purchaseKey`, đối soát `balanceAfter` ví công ty; `service='Standard'`, `shippingType='GDE'` — seller không chọn).
   - Thành công → stamp `sellerPrice`/`sellerCustomerId`/`sellerWalletTxnId` lên record `shipments`.
   - VNP lỗi → **hoàn tự động** `kind='label_refund'` cùng `requestId`; hoàn lỗi nữa thì log `seller-shipping.refund-failed` để admin xử tay.
4. Idempotency 2 tầng: unique index sổ ví `(customerId, kind, refs.requestId)` (kind trong khóa để cặp label/label_refund không đụng nhau) + `purchaseKey` sẵn có bên shipments — bấm đúp/retry KHÔNG trừ tiền 2 lần, trả lại nhãn cũ.

### 2.2 Lỗi phía seller — dịch về mã an toàn

BE ném `BadRequestException` với **message = đúng 1 mã** trong `SELLER_SHIP_ERROR_CODES` (`shared/client/seller-shipping.ts`): `missing_weight` / `over_max_weight` / `not_eligible` / `already_has_label` / `insufficient_funds` / `service_unavailable`. MỌI lỗi nội bộ (VNP sập, hết ví công ty, sai config, địa chỉ lỗi) gom về `service_unavailable` — chi tiết thật CHỈ vào Winston log + record `shipments`. FE map i18n `seller:buyLabel.errors.*`, mã lạ rơi về `service_unavailable`. Sai chủ đơn trả cùng `not_eligible` (không lộ đơn tồn tại). Filter global (`CustomExceptionFilter`) chỉ trả `message` nên không rò field khác.

### 2.3 Ví seller

- MỌI biến động tiền qua đúng 1 hàm `CustomerWalletService.applyTransaction()` — transaction Mongo (replica set) gói [pre-check requestId → kiểm `checkWalletGuard(balance, creditLimit, amount)` → insert record sổ có `balanceBefore`/`balanceAfter` → `$set walletBalance`]. Race trùng requestId → E11000 → trả record thắng cuộc. Cộng tiền (topup/hoàn) LUÔN cho kể cả ví đang âm.
- **Nạp phase 1 = TAY**: seller chuyển khoản ngoài hệ thống → admin bấm Nạp ở `/hub/wallets` (note bắt buộc, ghi kèm `byUserId`/`byUserName`). Cổng thanh toán tự động = phase sau.
- **Hạn mức nợ** `CustomerEntity.creditLimit` (mặc định 0) — số dư xuống được tới `−creditLimit`, admin đặt từng seller.
- **Hủy label**: seller KHÔNG tự hủy — admin hủy theo luồng fail-closed sẵn có (`VnpShipping.md` §4) rồi tự quyết hoàn ví bằng nút Điều chỉnh (chính sách hoàn VNP chưa rõ).

## 3. API / Schema

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `customer/wallet` | Số dư + hạn mức (`@Auth([Customer])`) |
| GET | `customer/wallet/transactions` | Sổ cái phân trang, filter `kind` |
| GET | `customer/shipping/price-table` | Bảng giá công khai (ẨN `enabled`) |
| GET | `customer/shipping/orders/:stagingId/quote` | Báo giá (`weightGram?`) — trả 200 kèm `eligible`/`errorCode` |
| POST | `customer/shipping/orders/:stagingId/label` | Mua (`weightGram`, `requestId` bắt buộc) |
| GET | `admin/customer-wallets` | List ví seller (`@Auth([Admin])`, search/activeOnly/paging) |
| GET | `admin/customer-wallets/:customerId` | Ví của MỘT seller, đọc mới (số dư + hạn mức + danh tính, cùng hình dạng một dòng của list) — dialog nạp/điều chỉnh/hạn mức đọc số này ở bước xác nhận thay vì tin dòng list có thể cũ |
| GET | `admin/customer-wallets/transactions` | Sổ cái MỌI seller, mới nhất trước (`@Auth([Admin])`; lọc `kind`/`from`/`to` (YYYY-MM-DD, ngày giờ VN)/`search` seller/`customerId`; mỗi dòng kèm `userSku`/`userEmail`/`fullName` + `productionIds` đã dịch từ `refs.orderIds` — mảng đó chứa `_id` đơn, vô nghĩa với nhân viên). Lọc dựng ở hàm thuần `wallet-txn-filter.ts` (+spec); index `{createdAt:-1}` + `{kind:1,createdAt:-1}` |
| GET | `admin/customer-wallets/:customerId/transactions` | Sổ cái 1 seller |
| POST | `admin/customer-wallets/:customerId/topup` | Nạp (+). Body: `requestId` (BẮT BUỘC), `amount`, `note` (bắt buộc), `externalTxnId?` (mã giao dịch ngân hàng), `attachmentUrl?` (link chứng từ, chỉ http/https; tải file thật là việc sau), `largeAmountAck` (**BẮT BUỘC = true khi `amount` ≥ `WALLET_BIG_AMOUNT_USD`**, từ 10/10/2026 — xác nhận đã soát sao kê; dưới ngưỡng thì bỏ qua; so ngưỡng trên số tiền ĐÃ làm tròn cent như sổ ghi — `999.995` ghi thành 1000 nên cũng phải xác nhận). Trả `replayed:true` khi `requestId` đã áp dụng trước đó (không ghi gì). 409 khi: cùng `requestId` khác số tiền; cùng `requestId` (gửi lại sau mất mạng) nhưng khác mã giao dịch / ghi chú / link chứng từ so với bản đã ghi — lần gửi này KHÔNG ghi thêm gì nhưng tiền ĐÃ được lần trước ghi, thông báo nêu giá trị đã ghi, hộp thoại hiện câu chung cho mọi 409 "Lần này không ghi thêm gì. Lần gửi trước có thể ĐÃ được ghi — xem sổ giao dịch…" + nút **Xem sổ cái** dạng nút chính, không gợi ý bấm lại (gửi lại y hệt vẫn là `replayed`); `externalTxnId` đã nạp (cho bất kỳ seller nào) — thông báo nêu seller + giờ + "dùng Điều chỉnh" |
| POST | `admin/customer-wallets/:customerId/adjust` | Điều chỉnh (±). Body: `requestId` (BẮT BUỘC), `amount`, `note` (bắt buộc), `largeAmountAck` (**BẮT BUỘC = true khi `|amount|` ≥ ngưỡng**, CẢ HAI chiều). Cùng cơ chế `replayed`/409 như nạp |
| PATCH | `admin/customer-wallets/:customerId/credit-limit` | Đặt hạn mức nợ. Body: `creditLimit`, `note?` (bắt buộc ở dialog `/adm`, tuỳ chọn ở API để caller cũ không gãy), `largeIncreaseAck` (**BẮT BUỘC = true khi phần TĂNG ≥ ngưỡng**; hạ hạn mức không bao giờ bị đòi — chặn ở `CustomerWalletService.updateCreditLimit` chứ không ở Zod, vì chỉ service biết hạn mức cũ). Mỗi lần đổi giá trị thật ghi 1 dòng audit CÙNG transaction; đặt đúng giá trị hiện có thì không ghi gì |
| GET | `admin/customer-wallets/:customerId/credit-limit-history` | Lịch sử đổi hạn mức, mới nhất trước: `from → to`, ai, lúc nào, lý do |
| GET/POST | `admin/seller-shipping/price-table{,/import}` | Xem/thay bảng giá (mốc tăng dần) |
| POST | `admin/seller-shipping/toggle` | Công tắc tổng seller mua label |

Shared (`packages/shared`): hàm thuần + hằng ở **`client/seller-shipping.ts`** (`computeChargeableWeightGram`/`computeDimWeightGram`/`resolveSellerShipPrice`/`parseSellerShipPriceCsv`/`SELLER_SHIP_ERROR_CODES`/`SellerShipPriceTableZod`) + **`client/wallet.ts`** (`WALLET_TXN_KINDS` — thêm một loại phải thêm nhãn ở CẢ 4 file i18n (`apps/seller` `seller.json` + `apps/web` `wallets.json`, vi + en; `wallet-kinds-i18n.spec.ts` kiểm) và màu ở `KIND_COLORS` của `wallet-view.tsx` (kiểu `Record<WalletTxnKind,…>` nên thiếu là lỗi biên dịch)) — nest-free cho `apps/seller`; DTO ở `dtos/customer-wallet.dto.ts` + `dtos/seller-shipping.dto.ts` (re-export client). `CustomerZod` thêm `walletBalance`/`creditLimit`.

```typescript
// customer_wallet_transactions — APPEND-ONLY
{ customerId, kind: 'topup'|'label'|'label_refund'|'order'|'adjust'
                  //   + 'import_tax'|'active'|'refund' — DECLARED ONLY, nothing writes them until the
                  //     order-charging engine ships (LegacyClone-Money.md §5.3 #3/#5),
  amount,                 // + cộng / − trừ (USD, round2)
  balanceBefore, balanceAfter,   // BẮT BUỘC mỗi record — seller xem được cả 2
  note?, byUserId?, byUserName?,
  refs?: { requestId?, shipmentId?, orderIds?, stagingOrderId?, externalTxnId?, attachmentUrl? } }
// unique partial: (customerId, kind, refs.requestId)
```

## 4. UI Components

- **`/portal/wallet`** (`wallet-view.tsx`, nav "Ví của tôi" 💰): 3 card (số dư — đỏ khi âm / hạn mức / bảng giá toggle), hint nạp tay, bảng sổ cái **có cột Trước → Sau** (desktop table + thẻ mobile), filter kind, phân trang. `KindBadge`/`SignedAmount` export cho hub dùng chung.
- **`BuyLabelDialog`** (`buy-label-dialog.tsx`): input cân (commit khi blur/Enter/nút "Tính giá" — không spam quote), breakdown cân điền/quy đổi/tính cước/mốc/giá/ví/còn lại, disable khi thiếu tiền, màn kết quả tracking + link label. Parent render CÓ ĐIỀU KIỆN (`orders-list-view.tsx` `buyTarget`) để mỗi lượt mở mount mới → `requestId` mới.
- **`/hub/wallets`** (`hub-wallets-view.tsx`, nav "Ví seller"): strip `MoneySummary` 4 card trên đầu — Ví VNP công ty (đọc sống `shipping-vnp/wallet`) · Thu seller (tiền vào, Σ `sellerPrice` + số label) · Chi VNP (tiền ra, `totals.cost` mọi label) · Lãi label seller (`sellerRevenue − sellerCost`), số lấy từ `GET shipping-vnp/shipments/stats` qua proxy hub (`@Auth` Admin nên token staff gọi được); card bảng giá (upload CSV parse client bằng `parseSellerShipPriceCsv` + công tắc + số mốc/ngày cập nhật) + bảng ví CHỈ ĐỌC (search, activeOnly, nút Sổ cái + link "Nạp / điều chỉnh ở /adm" mở `/adm/wallets?customer=<id>` ở tab mới, cần env `NEXT_PUBLIC_ADMIN_URL`) + `LedgerDialog`; i18n `hub.json` `wallets.summary.*`. **Quyết định (04/10/2026, onos-2d): thao tác ghi tiền đã GỠ khỏi hub** — một thao tác đụng tiền chỉ nên có MỘT đường vào (`/adm/wallets`). Giữ hai đường thì mọi lớp bảo vệ phải làm hai lần, người đọc code phải tìm cả hai mới biết luật đầy đủ, và sẽ có lúc thêm lớp bảo vệ ở một bên rồi quên bên kia — đúng chuyện đã xảy ra với `requestId`. Mang dialog sang hub cũng không được vì `apps/seller` dùng bộ component khác (viết lại logic tiền lần hai). API vẫn y nguyên nên session hub vẫn gọi được topup/adjust nếu ai đó cố tình; chỉ là không còn giao diện. **Cố ý KHÔNG siết thêm ở tầng API** (onos-2d, 04/10/2026): cả hai đều là phiên nhân viên có quyền Admin nên đây không phải lỗ hổng quyền mà chỉ là một cửa không còn ai gõ; siết sẽ phải phân biệt hai loại phiên nhân viên, phức tạp hơn giá trị mang lại.
- **`/adm/wallets`** (apps/web, `pages/wallets/` — trang Ví phía NHÂN VIÊN, MenuRestructure-CEO.md §8.2 #7): bảng ví (search, checkbox "Chỉ ví có tiền hoặc đã có giao dịch", số dư đỏ khi âm + nhãn "Vượt hạn mức" khi `balance < −creditLimit`; dùng `PageHeader` + `ResponsiveList` của a2) + bấm hàng mở `WalletLedgerSheet`. Bộ lọc nằm TRÊN URL (`?activeOnly=true&search=&customer=<id>&kind=`) để link menu mang sẵn bộ lọc mặc định (§8.1) và link sổ cái gửi được. **Không bao giờ gửi `activeOnly=false`** — `z.coerce.boolean` đọc chuỗi `"false"` thành `true`; muốn tắt lọc phải BỎ HẲN param. Sheet đọc ví MỚI qua `GET admin/customer-wallets/:id` (không tin dòng list) và hiện `StatCards` Số dư/Hạn mức/Còn được dùng, 3 nút **Nạp tiền / Điều chỉnh / Hạn mức nợ**, dòng thời gian đổi hạn mức (từ → đến · ai · lúc nào · lý do) và sổ cái lọc theo loại. Nút ghi tiền cố ý nằm TRONG sheet chứ không trên hàng danh sách: mở đúng một seller trước là một lớp xác nhận miễn phí, và trên điện thoại một hàng là một nút nguyên khối nên nút lồng trong nó vừa sai HTML vừa dễ bấm nhầm.
- **`WalletActionDialog`** (`pages/wallets/WalletActionDialog.tsx`) — đường ĐỤNG TIỀN THẬT, cố ý chậm và rõ ràng. Mount mới cho mỗi thao tác. Ba bước: (1) Form: số tiền (≤ 2 chữ số thập phân, ≤ $1.000.000), ghi chú BẮT BUỘC, [nạp] mã giao dịch ngân hàng, [nạp] link chứng từ chỉ http/https (tải file thật là việc sau); (2) Xác nhận: ĐỌC LẠI ví từ server, hiện số tiền cỡ lớn, "số dư trước → sau", "hạn mức trước → sau", "còn được dùng", mã giao dịch ở dạng đã chuẩn hoá (`normalizeExternalTxnId`, đúng như server sẽ lưu); điều chỉnh âm làm số dư xuống dưới `−hạn mức` bị CHẶN trước khi gọi API (`previewWalletOperation`, có spec ghim với `checkWalletGuard`); **từ $1.000 trở lên phải tích "đã đối chiếu sao kê"** mới bật nút (đổi hạn mức: tính theo mức TĂNG, hạ hạn mức không bị chặn); (3) Kết quả: số dư thật server trả về, và nếu `replayed` thì nói rõ "lần thử trước đã ghi, lần này KHÔNG ghi thêm". Chống ghi đôi ở phía giao diện: một `requestId` sinh khi mở dialog và gửi lại NGUYÊN giá trị ở mọi lần bấm/retry; nút khoá từ lúc bấm tới lúc có đáp, dialog không đóng được trong lúc đang gửi; mỗi cặp CHẾ ĐỘ + SỐ TIỀN có `requestId` riêng suốt đời hộp thoại (`nextWalletRequestAttempt`, đầu vào chỉ `{mode, amount}`; số tiền khác dưới khoá cũ server sẽ từ chối 409), và quay lại một số tiền ĐÃ gửi thì gửi lại đúng khoá của nó — A mất phản hồi → B → A chỉ ghi A MỘT lần (PR #77 bug 1, sửa 23/11/2026; trước đó chỉ nhớ lần thử cuối nên A thứ hai sinh khoá mới và ghi tiền lần nữa) — sửa ghi chú / mã ngân hàng / link chứng từ GIỮ khoá: gửi lại y hệt là `replayed`, gửi lại với metadata khác bản đã ghi thì server trả 409 (lần này không ghi thêm, nhưng tiền của lần trước ĐÃ nằm trong sổ). **Thông báo 409** (`dialog.review.conflictTitle`): web KHÔNG phân biệt được 3 loại 409 (khoá dùng lại với số tiền khác · gửi lại khác metadata — tiền ĐÃ ghi · mã ngân hàng đã nạp) vì filter lỗi toàn cục chỉ trả `message` — và cố ý không đoán theo chữ của message — nên tiêu đề là một câu đúng cho cả 3: "Lần này không ghi thêm gì. Lần gửi trước có thể ĐÃ được ghi — xem sổ giao dịch trước khi làm lại, đừng mở hộp thoại mới để nạp lại." (bản cũ "Chưa lưu — … không ghi gì" SAI ở loại thứ 2: người vận hành tin là chưa ghi, đóng, mở hộp thoại mới (khoá mới) rồi nạp lần nữa). Khi 409, nút **Xem sổ cái** là nút chính (không viền) thay vì nút phụ; e2e `wallet.spec.ts` (bug 2) kiểm sau 409 đóng + mở lại hộp thoại thì số dư chỉ cộng MỘT lần. Mất kết nối thì báo thẳng "chưa biết giao dịch đã ghi hay chưa, bấm lại để chắc — sẽ không ghi hai lần" thay vì "lỗi không rõ", kèm nút **Xem sổ cái** (đóng dialog, tải lại sổ cái và danh sách) để người vận hành NHÌN trước khi bấm lại hoặc sửa số tiền — ca duy nhất mà sửa số tiền là một thao tác mới thật sự. Đã kiểm: ghi đã tới server nhưng phản hồi bị cắt → nút dẫn tới sổ cái đang hiện `$50.00 → $90.00`. Chữ trong `wallets.json` (`actions.*`, `dialog.*`, `ledger.history*`).
  - **Đã kiểm trong trình duyệt** (04/10/2026) bằng một mock API dùng một lần chạy cục bộ + phiên nhân viên giả (dev chưa có tài khoản Admin thật): bấm đúp chỉ gửi MỘT request; link `javascript:` bị chặn; ô tích ≥ $1.000 giữ nút tắt tới khi tích; bị cắt phản hồi 2 lần rồi bấm lại → 3 request cùng `requestId`, số dư chỉ cộng một lần, giao diện báo replay (Chrome còn tự gửi lại trên socket đã bị reset — một cơ chế ghi đôi thật trước khi có `requestId`); trùng mã ngân hàng hiện đúng câu hướng dẫn; điều chỉnh vượt hạn mức bị chặn; đổi hạn mức hiện trong dòng thời gian; 390px không tràn ngang. **CHƯA kiểm với backend thật và đăng nhập thật** — cần một người có tài khoản Admin mở thử trước khi coi là xong.
- **`/adm/wallets/transactions`** (`pages/wallets/transactions.tsx`, legacy Billing › Transactions): sổ cái MỌI seller, chỉ đọc. Bộ lọc đều nằm trên URL: `?range=today|yesterday|7d|month|lastMonth|all` hoặc `?from=&to=` (YYYY-MM-DD, tính theo giờ VN — `walletRange.ts`), cộng `kind`, `search`, `customer`. **Không có param nào = 7 ngày qua, KHÔNG phải toàn bộ** (bảng chỉ lớn lên); muốn toàn bộ phải `range=all`. Link menu nên là `${PATHS.WALLET_TRANSACTIONS}?range=7d`. Cột: thời gian · seller (bấm → mở sổ cái seller ở `/adm/wallets?customer=`) · loại · số tiền · số dư trước → sau · mã sản xuất (đã dịch từ `refs.orderIds`) · ghi chú · người thao tác. KHÔNG có tab trạng thái Pending/Paid/Error của hệ cũ vì sổ ví chỉ ghi giao dịch đã chốt. i18n `wallets.json` (`txns.*`, `nav.*`).
- `/adm/shipments` (apps/web): cột "Thu seller" (`sellerPrice`) + 2 card dashboard **"Thu seller (tiền vào)"** (Σ `sellerPrice` + số label) và **"Lãi label seller"** (`sellerRevenue − sellerCost`) — số tính ở BE `getShipmentStats()` (`totals.sellerRevenue`/`sellerCost`/`sellerLabelCount`, chỉ đếm shipment có `sellerPrice` chưa hủy); "tiền ra" tổng = card "Tổng chi phí" sẵn có, ví VNP tổng = ô "Ví VNP" trên header trang.
- i18n: `apps/seller/src/i18n/locales/{vi,en}/seller.json` (`wallet.*`, `buyLabel.*` incl. `labelLink`, `nav.wallet`) + `hub.json` (`wallets.*`, `nav.wallets`) — namespace app-own, sửa trực tiếp; `apps/web` `shipments.json` (`table.sellerPrice`, `stats.sellerRevenue`, `stats.sellerMargin`).

## 5. Backend logic

- `customer-wallet/`: entity + `wallet-guard.ts` (hàm thuần `checkWalletGuard`/`round2` + spec — `round2` CHÍNH LÀ `roundCents` của `packages/shared/client/wallet.ts`, một hàm làm tròn duy nhất dùng chung với `requiresStatementCheck`/`previewWalletOperation` của dialog nhân viên) + service (`applyTransaction`/`getWallet`/`listTransactions`/`listWallets`/`updateCreditLimit`) + 2 controller. `walletBalance` TUYỆT ĐỐI không `$set` ngoài `applyTransaction`.
- `seller-shipping/`: `seller-label-eligibility.ts` (hàm thuần + spec) + service (`quote`/`buy`/`getPriceTable`/`importPriceTable`/`toggle`) + 2 controller. Module chỉ bind model (không import CustomerPortalModule/OrderModule). Feature bật khi: có bảng giá + `enabled !== false` + có `vnpEglobalConfig`.
- `shipping-vnp/shipment.entity.ts` thêm `sellerPrice`/`sellerCustomerId` (index)/`sellerWalletTxnId`; `toShipmentRecord()` trả 2 field đầu.
- Test: `NODE_ENV=test npx jest src/modules/customer-wallet src/modules/seller-shipping` (guard ví, eligibility, mốc giá/biên 10kg, parse CSV, bộ lọc sổ cái mọi seller `wallet-txn-filter.spec.ts`, ánh xạ seller + productionIds `list-all-transactions.spec.ts`).

### 5.1 Chống ghi trùng tiền (nạp/điều chỉnh tay)

Trước 04/10/2026 nạp/điều chỉnh tay KHÔNG truyền `refs.requestId` nên idempotency không bao giờ kích hoạt (bấm đúp hay retry sau timeout là cộng hai lần), và unique index chỉ dựa autoIndex. Nay có bốn lớp:

1. **Giao diện**: dialog sinh `requestId` (`crypto.randomUUID`) MỘT lần khi mở, gửi lại nguyên giá trị đó ở mọi lần bấm/retry; mở dialog mới mới có mã mới (dialog ở `/adm/wallets` — hub không còn thao tác ghi tiền).
2. **API**: `requestId` bắt buộc ở `TopupWalletZod`/`AdjustWalletZod`; `applyTransaction` có `strictReplay` (chỉ các đường nhân viên bật): cùng `requestId` mà khác số tiền — hoặc (từ bản 07/11) khác mã ngân hàng / ghi chú / link chứng từ so với bản đã ghi — → 409 thay vì lặng lẽ trả dòng cũ. Mặc định tắt vì mua label báo lại giá giữa các lần retry.
3. **DB**: hai unique index tạo TƯỜNG MINH ở `CustomerWalletService.ensureIndexes()` (boot, không await, lỗi ghi log `CustomerWallet`): `(customerId, kind, refs.requestId)` (tên mặc định, khớp index autoIndex đã dựng) và `topup_externalTxnId_unique` — `refs.externalTxnId` duy nhất giữa MỌI lần nạp, bất kể seller/nhân viên/`requestId`. Mã được chuẩn hoá (bỏ khoảng trắng, in hoa) bằng `normalizeExternalTxnId` (`packages/shared/client/wallet.ts`, dùng chung với dialog) trước khi lưu vì "abc 123" và "ABC123" là một giao dịch.
4. **Tường minh khi trùng**: lỗi trùng mã giao dịch nói rõ phải làm gì tiếp, không chỉ báo trùng.

Giới hạn cần biết: khoá `requestId` là THEO seller (`customerId` nằm trong khoá, dùng chung với mua label) nên cùng `requestId` cho hai seller khác nhau KHÔNG bị phát hiện — dialog sinh UUID mới mỗi lần mở nên giao diện không tự gây ra chuyện này. Lớp 3 là lớp chặn cho trường hợp hai nhân viên nhập cùng một dòng sao kê.

Test: `wallet-idempotency.spec.ts` (dùng chung harness `wallet-test-db.ts`) chạy trên MongoDB replica set THẬT (cơ sở dữ liệu tạm, xoá sau khi chạy; autoIndex tắt nên chỉ có index do `ensureIndexes` tạo; thiếu Mongo thì FAIL, `SKIP_DB_TESTS=1` để bỏ qua tường minh) — chờ chọn server Mongo `WALLET_TEST_SERVER_SELECTION_MS` (mặc định 30 s) và timeout test + hook của các file dùng harness `WALLET_TEST_TIMEOUT_MS` (mặc định 60 s, `jest.setTimeout` trong harness): mặc định cũ 4 s + 5 s của Jest làm 4 suite DB timeout khi chạy CẢ apps/api dù chạy riêng thì xanh — gồm gọi hai lần, 10 lượt song song, khác số tiền, trùng mã ngân hàng khác tab/seller, 6 lượt đua cùng một mã. Kiểm chứng bằng cách tắt `ensureIndexes`: bài kiểm index và bài đua theo mã ngân hàng chuyển đỏ. `wallet-ensure-indexes.spec.ts`, `wallet-reference.spec.ts`.

### 5.2 Dấu vết đổi hạn mức nợ (`customer_credit_limit_changes`)

Nâng hạn mức là cho seller tiêu tiền chưa nạp, nên ai/lúc nào/từ-đến/lý do phải bền và tra được (không nằm trong file log xoay vòng). Collection RIÊNG, append-only (`customer-credit-limit-change.entity.ts`): giá trị mới và dòng audit ghi trong CÙNG một transaction Mongo (không có thay đổi nào thiếu dấu vết, cũng không có dấu vết cho thay đổi không xảy ra), `from` đọc trong cùng snapshot với lúc ghi; đổi song song thì mỗi dòng ghi đúng giá trị nó thay (chuỗi `from` = `to` dòng trước, không hở không trùng).

Vì sao KHÔNG nhét vào chỗ khác:
- **Không phải dòng 0 đồng trong `customer_wallet_transactions`**: đổi hạn mức không dời đồng nào, và mọi dòng sổ ví là `balanceBefore → balanceAfter`; dòng 0 đồng làm hỏng ngữ nghĩa sổ.
- **Không phải mảng trên `customers`**: `toSafeCustomer()` trả MỌI path trong schema cho seller, còn dấu vết này mang tên nhân viên. Collection riêng thì không thể rò qua document khách theo mặc định, và không làm document khách phình dần.

Test: `credit-limit-history.spec.ts` (MongoDB thật, dùng chung `wallet-test-db.ts`): ghi đủ ai/từ/đến/lý do, mới nhất trước, đặt lại đúng giá trị không ghi gì, seller không tồn tại không để lại dòng nào, 4 lượt đổi song song tạo chuỗi liền mạch (kiểm chứng: bỏ transaction thì bài này chuyển đỏ), và không lọt vào document khách.

## 6. Performance notes

- Quote 3 query nhỏ (staging by id, orders by productionId `$in`, config có Redis cache 1h) — không aggregation.
- Sổ cái đọc theo index `{customerId, createdAt: -1}`; list ví hub 1 find + 1 aggregate lastTxn theo lô id trang hiện tại.
- Transaction Mongo chỉ bọc 3 thao tác nhỏ; `withTransaction` tự retry write-conflict khi 2 giao dịch cùng seller chạy song song.

## 7. Permissions

- Seller: `@Auth([RoleType.Customer])`, prefix `customer/` (RolesGuard chặn vai Customer ngoài prefix này — lý do KHÔNG nới `shipping-vnp/*`).
- Admin: `@Auth([RoleType.Admin])` (SuperAdmin kế thừa), prefix `admin/...` cố ý không chứa `/customer/`.
- KHÔNG dùng permission-catalog (portal seller không dùng hệ permission nội bộ).

## 8. Phase sau (đã chốt dời — memory `seller-wallet-label`)

Cổng thanh toán nạp tự động · seller tự hủy + hoàn tự động (chờ chính sách VNP) · bật gate `kind='order'` trừ tiền đơn khi push · giá theo tier VIP (`tierPrices` trong config) · ngưỡng cảnh báo ví VNP công ty thấp → tự tắt nút mua + báo Telegram.
