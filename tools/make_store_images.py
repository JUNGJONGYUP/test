"""링크 미리보기 그림과 플레이 스토어 그림 만들기 (PC에서. 필요: pip install pillow)

    python tools/make_store_images.py promo
        icons/og-image.png         카카오톡·문자 링크 미리보기 (1200x630)
        store/feature-graphic.png  스토어 그래픽 이미지 (1024x500)
        store/icon-512.png         스토어 앱 아이콘 (512x512)

    python tools/make_store_images.py shots <화면 사진 폴더>
        폴더 안의 1-home.jpg, 2-solve.jpg, 3-wrong.jpg, 4-import.jpg, 5-kkamji.jpg
        (휴대폰 크기 390x780 화면을 찍은 세로 사진)으로 아래 두 가지를 만들어요.
        store/phone-*.jpg   스토어 스크린샷 (1080x1920, 위에 설명 글)
        screenshots/*.jpg   앱 설치 창에 보이는 사진 (manifest.webmanifest의 screenshots)
        사진 크기가 바뀌면 manifest.webmanifest의 sizes도 같이 바꿔 주세요.

글꼴은 Windows의 Noto Sans KR(C:/Windows/Fonts/NotoSansKR-*.ttf)을 써요.
"""
import os
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.stdout.reconfigure(encoding='utf-8')
ROOT = Path(__file__).resolve().parent.parent
FONTS = 'C:/Windows/Fonts/'

TITLE = '시험판'
SUB = '문제집 풀이 · 채점 · 해설 · 오답노트'
LINE3 = '설치 없이 휴대폰·PC 브라우저에서 무료로'
LINE3_STORE = '문제집을 넣고 한 문제씩 풀며 바로 채점'

INK = (30, 27, 75)
BRAND = (79, 70, 229)
MUTED = (91, 97, 112)

# 스토어 스크린샷: (찍은 사진, 파일 이름, 제목, 설명, 설치 창 설명) — 이 순서로 번호가 붙어요
SHOTS = [
    ('2-solve.jpg', 'solve', '한 문제씩 풀고 바로 채점', '수식도 깔끔하게, 해설은 바로 아래에', '한 문제씩 풀고 바로 채점하는 화면'),
    ('4-import.jpg', 'import', '사진·PDF를 AI가 읽어서 등록', 'AI 키가 없으면 붙여넣어 등록해도 돼요', '사진이나 PDF로 문제집을 넣는 화면'),
    ('3-wrong.jpg', 'wrong', '틀린 문제는 오답노트로', '다시 맞히면 저절로 빠져요', '틀린 문제를 모아 보는 오답노트'),
    ('5-kkamji.jpg', 'kkamji', '깜지로 손에 익히기', '보고 쓰고, 정답을 가리고 다시 풀어요', '문제와 정답을 손글씨로 써 보는 깜지'),
    ('1-home.jpg', 'home', '내 문제집과 진도를 한눈에', '푼 문제·정답률·오답 수를 바로 봐요', '문제집 목록과 진도'),
]


def font(name, size):
    return ImageFont.truetype(FONTS + name, size)


def fit(name, size, text, max_w):
    while size > 10:
        f = font(name, size)
        if f.getlength(text) <= max_w:
            return f
        size -= 1
    return font(name, size)


# ---------- 링크 미리보기·그래픽 이미지 ----------

def promo_background(w, h):
    # 왼쪽 위 연한 남보라 → 오른쪽 아래 거의 흰색
    img = Image.new('RGB', (w, h))
    px = img.load()
    a, b = (232, 235, 255), (252, 252, 255)
    for y in range(h):
        for x in range(w):
            t = (x / w * 0.65 + y / h * 0.35)
            px[x, y] = tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))
    # 은은한 원 두 개
    deco = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(deco)
    d.ellipse((w * 0.72, -h * 0.35, w * 1.15, h * 0.45), fill=BRAND + (18,))
    d.ellipse((-w * 0.12, h * 0.62, w * 0.22, h * 1.3), fill=BRAND + (14,))
    return Image.alpha_composite(img.convert('RGBA'), deco)


def paste_icon(img, size, x, y):
    icon = Image.open(ROOT / 'icons/icon-512.png').convert('RGBA').resize((size, size), Image.LANCZOS)
    # 부드러운 그림자
    sh = Image.new('RGBA', img.size, (0, 0, 0, 0))
    mask = icon.split()[3].point(lambda v: int(v * 0.35))
    shadow = Image.new('RGBA', (size, size), BRAND + (255,))
    shadow.putalpha(mask)
    sh.paste(shadow, (x, y + size // 14), shadow)
    sh = sh.filter(ImageFilter.GaussianBlur(size // 12))
    img.alpha_composite(sh)
    img.alpha_composite(icon, (x, y))


def centered(d, text, f, y, w, color):
    tw = f.getlength(text)
    d.text(((w - tw) / 2, y), text, font=f, fill=color)


def og_image(out):
    w, h = 1200, 630
    img = promo_background(w, h)
    paste_icon(img, 200, (w - 200) // 2, 62)
    d = ImageDraw.Draw(img)
    centered(d, TITLE, font('NotoSansKR-Bold.ttf', 100), 268, w, INK)
    centered(d, SUB, fit('NotoSansKR-Medium.ttf', 44, SUB, w - 160), 418, w, BRAND)
    centered(d, LINE3, fit('NotoSansKR-Regular.ttf', 32, LINE3, w - 200), 490, w, MUTED)
    img.convert('RGB').save(out, optimize=True)


def feature_graphic(out):
    w, h = 1024, 500
    img = promo_background(w, h)
    size = 210
    x0, y0 = 92, (h - size) // 2
    paste_icon(img, size, x0, y0)
    d = ImageDraw.Draw(img)
    tx = x0 + size + 56
    max_w = w - tx - 56
    d.text((tx, 92), TITLE, font=font('NotoSansKR-Bold.ttf', 96), fill=INK)
    d.text((tx, 256), SUB, font=fit('NotoSansKR-Medium.ttf', 38, SUB, max_w), fill=BRAND)
    d.text((tx, 318), LINE3_STORE, font=fit('NotoSansKR-Regular.ttf', 28, LINE3_STORE, max_w), fill=MUTED)
    img.convert('RGB').save(out, optimize=True)  # 스토어 규칙: 투명 없는 이미지


def store_icon(out):
    # 꽉 찬 네모 (스토어가 모서리를 알아서 둥글게 잘라요)
    base = Image.new('RGBA', (512, 512), (91, 91, 231, 255))
    base.alpha_composite(Image.open(ROOT / 'icons/icon-maskable-512.png').convert('RGBA'))  # 꽉 찬 배경
    base.alpha_composite(Image.open(ROOT / 'icons/icon-512.png').convert('RGBA'))  # 그 위에 일반 아이콘
    base.save(out, optimize=True)


# ---------- 스토어 스크린샷 ----------

W, H = 1080, 1920
SCALE = 1.08
RADIUS = 42


def shot_background():
    top, bottom = Image.new('RGB', (W, H), (228, 232, 255)), Image.new('RGB', (W, H), (250, 250, 255))
    img = Image.composite(bottom, top, Image.linear_gradient('L').resize((W, H))).convert('RGBA')
    deco = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(deco)
    d.ellipse((W * 0.62, -H * 0.12, W * 1.25, H * 0.2), fill=BRAND + (16,))
    d.ellipse((-W * 0.3, H * 0.7, W * 0.35, H * 1.08), fill=BRAND + (12,))
    return Image.alpha_composite(img, deco)


def rounded(im, r):
    m = Image.new('L', im.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, im.size[0] - 1, im.size[1] - 1), r, fill=255)
    out = im.convert('RGBA')
    out.putalpha(m)
    return out


def store_shot(src, title, sub):
    shot = Image.open(src).convert('RGB')
    sw, sh = round(shot.width * SCALE), round(shot.height * SCALE)
    shot = shot.resize((sw, sh), Image.LANCZOS)
    img = shot_background()
    x, y = (W - sw) // 2, H - sh - 58
    shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle((x, y + 14, x + sw, y + sh + 14), RADIUS, fill=(40, 36, 110, 70))
    img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(22)))
    border = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle((x - 3, y - 3, x + sw + 2, y + sh + 2), RADIUS + 3, fill=(205, 209, 235, 255))
    img = Image.alpha_composite(img, border)
    s = rounded(shot, RADIUS)
    img.paste(s, (x, y), s)
    d = ImageDraw.Draw(img)
    mid = y / 2
    d.text((W / 2, mid - 34), title, font=fit('NotoSansKR-Bold.ttf', 72, title, W - 120), fill=INK, anchor='mm')
    d.text((W / 2, mid + 50), sub, font=fit('NotoSansKR-Medium.ttf', 40, sub, W - 140), fill=MUTED, anchor='mm')
    return img.convert('RGB')


def shots(folder):
    (ROOT / 'store').mkdir(exist_ok=True)
    (ROOT / 'screenshots').mkdir(exist_ok=True)
    for i, (src, name, title, sub, label) in enumerate(SHOTS, 1):
        p = Path(folder) / src
        out = ROOT / f'store/phone-{i}-{name}.jpg'
        store_shot(p, title, sub).save(out, quality=92, optimize=True, progressive=True)
        raw = Image.open(p).convert('RGB')
        rp = ROOT / f'screenshots/{i}-{name}.jpg'
        raw.save(rp, quality=88, optimize=True, progressive=True)
        print(f'{out.relative_to(ROOT)}  |  {rp.relative_to(ROOT)} {raw.width}x{raw.height}  ({label})')


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else ''
    if cmd == 'promo':
        (ROOT / 'store').mkdir(exist_ok=True)
        og_image(ROOT / 'icons/og-image.png')
        feature_graphic(ROOT / 'store/feature-graphic.png')
        store_icon(ROOT / 'store/icon-512.png')
        print('icons/og-image.png, store/feature-graphic.png, store/icon-512.png')
    elif cmd == 'shots' and len(sys.argv) > 2:
        shots(sys.argv[2])
    else:
        print(__doc__)
        sys.exit(1)
