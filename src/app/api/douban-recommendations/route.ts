import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

interface DoubanRecommendation {
  doubanId: string;
  title: string;
  poster: string;
  rating: string;
}

interface RexxarRecommendationItem {
  id?: string | number;
  title?: string;
  pic?: { large?: string; normal?: string; small?: string };
  rating?: { value?: number | string | null };
}

// 豆瓣移动端推荐接口。直连 m.douban.com 失败时再尝试社区 CDN 镜像，
// 避免原来抓取 movie.douban.com HTML 在无浏览器环境/反爬下直接 500。
const REXXAR_BASES = [
  'https://m.douban.com',
  'https://m.douban.cmliussss.net',
  'https://m.douban.cmliussss.com',
];

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  Referer: 'https://m.douban.com/',
  Accept: 'application/json, text/plain, */*',
};

async function fetchRecommendationsOnce(
  base: string,
  type: 'tv' | 'movie',
  doubanId: string
): Promise<RexxarRecommendationItem[] | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(
      `${base}/rexxar/api/v2/${type}/${encodeURIComponent(
        doubanId
      )}/recommendations?count=20`,
      {
        headers: REQUEST_HEADERS,
        signal: controller.signal,
        cache: 'no-store',
      }
    );
    clearTimeout(timeoutId);
    if (!response.ok) return null;
    const data = await response.json();
    return Array.isArray(data) ? data : null;
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

async function getRecommendations(
  doubanId: string
): Promise<DoubanRecommendation[]> {
  for (const base of REXXAR_BASES) {
    for (const type of ['tv', 'movie'] as const) {
      const items = await fetchRecommendationsOnce(base, type, doubanId);
      if (!items) continue;
      const recommendations = items
        .map((item) => ({
          doubanId: String(item.id ?? ''),
          title: item.title || '',
          poster: item.pic?.large || item.pic?.normal || item.pic?.small || '',
          rating:
            item.rating?.value !== undefined && item.rating?.value !== null
              ? String(item.rating.value)
              : '',
        }))
        .filter((item) => item.doubanId && item.title);
      if (recommendations.length > 0) {
        return recommendations;
      }
    }
  }
  return [];
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const doubanId = searchParams.get('id');

  if (!doubanId) {
    return NextResponse.json({ error: 'Missing douban ID' }, { status: 400 });
  }
  if (!/^\d+$/.test(doubanId)) {
    return NextResponse.json({ error: 'Invalid douban ID' }, { status: 400 });
  }

  try {
    const recommendations = await getRecommendations(doubanId);
    return NextResponse.json(
      { recommendations },
      {
        headers: {
          // 空结果只短缓存，避免上游临时故障被长时间固化
          'Cache-Control': recommendations.length
            ? 'public, max-age=3600, s-maxage=3600'
            : 'public, max-age=60, s-maxage=60',
        },
      }
    );
  } catch (error) {
    console.error('Douban recommendations fetch error:', error);
    return NextResponse.json(
      { recommendations: [] },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
