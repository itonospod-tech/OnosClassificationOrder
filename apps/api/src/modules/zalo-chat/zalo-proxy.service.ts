import { Readable } from 'node:stream';

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { ZaloProxyOptions } from '@zero-126/zalo-sdk/next';
import { createZaloProxyHandler, createZaloSocketProxyHandler } from '@zero-126/zalo-sdk/next';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { ApiConfigService } from '../../shared/services/api-config.service';
import { TELEGRAM_PROXY_PREFIX, TG_USER_ENGINE_PREFIX, TG_USER_PROXY_PREFIX, ZALO_PROXY_PREFIX } from './zalo-chat.constants';
import { ZaloChatService } from './zalo-chat.service';

type Handler = (req: Request, ctx?: { params?: Promise<{ path?: string[] }> }) => Promise<Response>;

/**
 * Cầu nối giữa app và Zalo Engine.
 *
 * Vì sao DÙNG LẠI handler của nhà cung cấp thay vì tự viết forward: hợp đồng
 * với engine không chỉ là "ký HMAC rồi chuyển tiếp" — còn có danh sách header
 * phải bỏ, trần chờ RIÊNG cho các đường chậm (gửi tệp 60s, phần còn lại 30s),
 * đường `push/sw.js` phải phục vụ tại app với đúng MIME, và `directory` KHÔNG
 * được chuyển sang engine. Chép tay bốn thứ đó là bốn chỗ để lệch âm thầm mỗi
 * lần nhà cung cấp ra bản mới.
 *
 * Việc còn lại chỉ là dịch Fastify ⇄ Web `Request`/`Response`.
 *
 * Gắn ở hook `onRequest`, KHÔNG phải controller Nest: hook chạy TRƯỚC khâu đọc
 * body, nên `req.raw` còn nguyên luồng — điều kiện bắt buộc để chuyển tiếp
 * multipart (gửi ảnh/tệp) mà không phải nạp cả tệp vào RAM.
 */
@Injectable()
export class ZaloProxyService implements OnModuleInit {
  private readonly logger = new Logger(ZaloProxyService.name);
  private rest!: Record<string, Handler>;
  private socket!: Record<string, Handler>;
  /** Khu Telegram: CÙNG factory, chỉ khác tiền tố phía engine (gói 1.44.1). */
  private telegram!: Record<string, Handler>;
  /** Telegram cá nhân (gói 1.53.8): đường app `/api/tg-user` → engine `/api/tg-user/public`. */
  private tgUser!: Record<string, Handler>;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly configService: ApiConfigService,
    private readonly chatService: ZaloChatService,
  ) {}

  onModuleInit(): void {
    const { url, secret } = this.configService.zaloEngine;
    const opts: ZaloProxyOptions = {
      engineUrl: url,
      engineSecret: secret,
      getUser: (req) => this.chatService.docPhien(req.headers.get('cookie') ?? undefined),
      // Danh bạ nhân sự cho dialog "Phân quyền" (proxy phục vụ tại app, không
      // forward sang engine). Thiếu callback này thì endpoint trả [] và dialog
      // báo "Không có user nào trong role này" — lỗi ops báo 08/09/2026.
      listUsers: () => this.chatService.danhBa(),
    };
    this.rest = createZaloProxyHandler(opts) as unknown as Record<string, Handler>;
    this.socket = createZaloSocketProxyHandler(opts) as unknown as Record<string, Handler>;
    this.telegram = createZaloProxyHandler({ ...opts, enginePrefix: TELEGRAM_PROXY_PREFIX }) as unknown as Record<string, Handler>;
    this.tgUser = createZaloProxyHandler({ ...opts, enginePrefix: TG_USER_ENGINE_PREFIX }) as unknown as Record<string, Handler>;

    if (!url || !secret) {
      this.logger.warn('[zalo-chat] chưa cấu hình ZALO_ENGINE_URL/ZALO_ENGINE_SECRET — màn chat sẽ báo lỗi cấu hình.');
    }

    // `main-nest.ts` còn dựng một tiến trình MICROSERVICE nạp cùng AppModule —
    // ở đó không có HTTP adapter, `httpAdapter` là null. Không chặn ở đây thì
    // tiến trình đó sập ngay lúc khởi động (đã dính một lần).
    const adapter = this.adapterHost?.httpAdapter;
    if (!adapter || typeof adapter.getInstance !== 'function') {
      this.logger.log('[zalo-chat] không có HTTP adapter (tiến trình microservice) — bỏ qua gắn proxy.');

      return;
    }

    const fastify = adapter.getInstance<FastifyInstance>();
    fastify.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      const tien = [ZALO_PROXY_PREFIX, TELEGRAM_PROXY_PREFIX, TG_USER_PROXY_PREFIX].find((p) => req.url === p || req.url.startsWith(`${p}/`));
      if (!tien) return;
      await this.chuyenTiep(req, reply, tien);
    });
    this.logger.log(
      `[zalo-chat] proxy sẵn sàng tại ${ZALO_PROXY_PREFIX}/*, ${TELEGRAM_PROXY_PREFIX}/* và ${TG_USER_PROXY_PREFIX}/* → ${url || '(chưa cấu hình)'}`,
    );
  }

  private async chuyenTiep(req: FastifyRequest, reply: FastifyReply, tienTo: string): Promise<void> {
    const duongDan = req.url.split('?')[0];
    const doanSau = duongDan.slice(tienTo.length).replace(/^\//, '');
    // Giải mã từng đoạn: handler của nhà cung cấp mã hoá lại khi dựng URL đích,
    // giống hệt cách Next đưa `params.path` vào (đã giải mã).
    const doan = doanSau ? doanSau.split('/').map((s) => decodeURIComponent(s)) : [];
    const laTgUser = tienTo === TG_USER_PROXY_PREFIX;
    const laTelegram = tienTo === TELEGRAM_PROXY_PREFIX || laTgUser;
    // Telegram chưa có đường socket riêng — thời gian thực vẫn đi qua socket Zalo.
    const laSocket = !laTelegram && doan[0] === 'socket';

    const co = laTgUser ? this.tgUser : laTelegram ? this.telegram : laSocket ? this.socket : this.rest;
    const handler = co[req.method] as Handler | undefined;
    if (!handler) {
      await reply.status(405).send({ error: 'method_not_allowed' });

      return;
    }

    const request = this.doiSangWebRequest(req);
    let res: Response;
    try {
      res = await handler(request, { params: Promise.resolve({ path: laSocket ? doan.slice(1) : doan }) });
    } catch (error) {
      this.logger.error(`[zalo-chat] proxy hỏng ở ${duongDan}: ${(error as Error).message}`);
      await reply.status(502).send({ error: 'proxy_failed' });

      return;
    }

    res.headers.forEach((value, key) => {
      // `set-cookie` có thể nhiều dòng — Headers gộp bằng dấu phẩy, tách lại.
      if (key.toLowerCase() === 'set-cookie') reply.header(key, value.split(/,(?=[^;]+?=)/));
      else reply.header(key, value);
    });
    reply.status(res.status);
    await reply.send(res.body ? Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]) : null);
  }

  private doiSangWebRequest(req: FastifyRequest): Request {
    const host = req.headers.host ?? 'localhost';
    const scheme = (req.headers['x-forwarded-proto'] as string | undefined) ?? req.protocol ?? 'http';
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (v === undefined) continue;
      for (const item of Array.isArray(v) ? v : [v]) headers.append(k, String(item));
    }

    const coBody = req.method !== 'GET' && req.method !== 'HEAD';

    return new Request(`${scheme}://${host}${req.url}`, {
      method: req.method,
      headers,
      // Luồng thô: chưa qua bộ đọc body của Fastify vì hook này chạy ở `onRequest`.
      body: coBody ? (Readable.toWeb(req.raw) as ReadableStream) : undefined,
      // Bắt buộc khi body là luồng (fetch của Node 18+).
      duplex: 'half',
    } as RequestInit);
  }
}
