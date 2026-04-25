interface Env {
  PERSONAL_API_KEY: string;
  PERSONAL_API_URL: string;
}

const encoder = new TextEncoder();

// 需要忽略的headers
const HEADER_KEYS_TO_IGNORE = new Set([
  'authorization',
  'content-length',
  'content-type',
  'user-agent',
]);

// Uint8Array 转 hex 字符串
function toHex(buf: Uint8Array): string {
  return Array.from(buf).map(b => b.toString(16).padStart(2, '0')).join('');
}

// HMAC-SHA256 (Web Crypto API)
async function hmac(key: Uint8Array, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data));
  return new Uint8Array(sig);
}

// SHA256 哈希 (Web Crypto API)
async function sha256(data: string): Promise<string> {
  const hashBuf = await crypto.subtle.digest('SHA-256', encoder.encode(data));
  return toHex(new Uint8Array(hashBuf));
}

// URI编码函数
function uriEscape(str: string): string {
  try {
    return encodeURIComponent(str)
      .replace(/[^A-Za-z0-9_.~\-%]+/g, (c) => c)
      .replace(/[*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch (e) {
    return '';
  }
}

// 查询参数转字符串
function queryParamsToString(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => {
      const val = params[key];
      if (typeof val === 'undefined' || val === null) {
        return undefined;
      }
      const escapedKey = uriEscape(key);
      if (!escapedKey) {
        return undefined;
      }
      return `${escapedKey}=${uriEscape(val)}`;
    })
    .filter((v): v is string => v !== undefined)
    .join('&');
}

// 获取签名headers
function getSignHeaders(originHeaders: Record<string, string>, needSignHeaders?: string[]): [string, string] {
  function trimHeaderValue(header: string): string {
    return header?.toString().trim().replace(/\s+/g, ' ') ?? '';
  }

  let h = Object.keys(originHeaders);
  if (Array.isArray(needSignHeaders)) {
    const needSignSet = new Set([...needSignHeaders, 'x-date', 'host'].map((k) => k.toLowerCase()));
    h = h.filter((k) => needSignSet.has(k.toLowerCase()));
  }
  h = h.filter((k) => !HEADER_KEYS_TO_IGNORE.has(k.toLowerCase()));
  const signedHeaderKeys = h
    .slice()
    .map((k) => k.toLowerCase())
    .sort()
    .join(';');
  const canonicalHeaders = h
    .sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
    .map((k) => `${k.toLowerCase()}:${trimHeaderValue(originHeaders[k])}`)
    .join('\n');
  return [signedHeaderKeys, canonicalHeaders];
}

// 提交任务到即梦AI（使用最新的ARK API）
async function submitTask(imageBase64: string, prompt: string, env: Env) {
  const { PERSONAL_API_KEY: apiKey, PERSONAL_API_URL: apiUrl } = env;

  // 移除base64前缀，只保留纯base64编码
  const cleanImageBase64 = imageBase64.replace(/^data:image\/(png|jpeg|jpg|gif);base64,/, '');

  // 构建请求体
  const requestBody = {
    model: "doubao-seedream-4-5-251128",
    prompt: prompt,
    image: cleanImageBase64, // 使用纯base64格式的图片
    sequential_image_generation: "disabled",
    response_format: "url",
    size: "2K",
    stream: false,
    watermark: true
  };

  const response = await fetch(apiUrl || 'https://ark.cn-beijing.volces.com/api/v3/images/generations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify(requestBody)
  });

  // 使用clone()创建响应副本，避免body stream already read错误
  const clonedResponse = response.clone();

  let responseText: string;
  try {
    responseText = await clonedResponse.text();
    console.log('Submit API Response:', response.status, responseText);
  } catch (err) {
    throw new Error(`Failed to read response: ${err instanceof Error ? err.message : 'Unknown error'}`);
  }

  if (!response.ok) {
    try {
      const errorData = JSON.parse(responseText);
      const errorMessage = errorData.error || errorData.message || `API request failed: ${response.status}`;
      
      if (errorMessage.includes('Risk') || errorMessage.includes('risk')) {
        throw new Error(`IMAGE_RISK: 图片未能通过安全检测，请尝试使用其他图片。`);
      }
      
      throw new Error(errorMessage);
    } catch (err) {
      if (err instanceof Error && err.message.includes('IMAGE_RISK')) {
        throw err;
      }
      throw new Error(`API request failed: ${response.status} ${responseText}`);
    }
  }

  try {
    const data = JSON.parse(responseText);
    return data;
  } catch (err) {
    throw new Error(`Failed to parse response: ${err instanceof Error ? err.message : 'Unknown error'}`);
  }
}

// 轮询等待任务完成（新API可能不需要轮询，直接返回结果）
async function waitForTaskCompletion(taskId: string, env: Env, maxAttempts = 60, intervalMs = 3000): Promise<string> {
  // 新API可能直接返回结果，这里简化处理
  // 实际实现根据API响应格式调整
  throw new Error('waitForTaskCompletion not implemented for new API');
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const { request, env } = context;
    const { imageBase64, prompt } = await request.json();

    if (!imageBase64) {
      return Response.json(
        { error: 'Missing imageBase64 parameter' },
        { status: 400 }
      );
    }

    if (!prompt) {
      return Response.json(
        { error: 'Missing prompt parameter' },
        { status: 400 }
      );
    }

    console.log('Submitting AI optimization task...');
    const result = await submitTask(imageBase64, prompt, env);

    // 处理新API的响应格式
    if (result.data && result.data[0] && result.data[0].url) {
      // 新API响应格式
      const imageUrl = result.data[0].url;
      console.log('AI optimization completed, image URL:', imageUrl);
      
      return Response.json({
        success: true,
        imageUrl: imageUrl
      });
    } else if (result.imageUrl) {
      // 兼容旧API响应格式
      console.log('AI optimization completed, image URL:', result.imageUrl);
      
      return Response.json({
        success: true,
        imageUrl: result.imageUrl
      });
    } else {
      return Response.json(
        { error: 'Failed to get optimized image', details: result },
        { status: 500 }
      );
    }

  } catch (error) {
    console.error('AI optimization error:', error);
    return Response.json(
      {
        error: 'AI optimization failed',
        message: error instanceof Error ? error.message : 'Unknown error'
      },
      { status: 500 }
    );
  }
};
