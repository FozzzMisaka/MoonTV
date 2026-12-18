import { NextRequest, NextResponse } from 'next/server';

import { suwayomiClient } from '@/lib/suwayomi.client';

import { getAuthorizedUsername } from '../_utils';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const username = await getAuthorizedUsername(request);
  if (username instanceof NextResponse) return username;

  try {
    const lang = new URL(request.url).searchParams.get('lang') || process.env.SUWAYOMI_DEFAULT_LANG || 'zh';
    const sources = await suwayomiClient.getSources(lang);
    return NextResponse.json({ sources });
  } catch (error) {
    // Suwayomi 未配置或不可达时返回空源列表，避免页面因 500 跳回首页
    const message = (error as Error).message || '';
    const configured = !/未配置/.test(message);
    if (configured) {
      console.warn('获取漫画源失败，已降级为空列表:', message);
    }
    return NextResponse.json(
      { sources: [], configured: false },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
