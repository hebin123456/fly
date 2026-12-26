#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_board.py — 按参考图重建「飞行棋」棋盘 SVG（纯矢量，无外链资源）。

用法:
    python scripts/build_board.py [输出路径]
默认输出到项目根目录的 feixingqi-board.svg。

坐标体系:
    棋盘为 17 x 17 格，单格 U = 26.5，viewBox = 0 0 450.5 450.5。
    列/行边界均为 U 的整数倍；圆心坐标为格中心 (j+0.5)*U。
"""
import os
import sys

U = 26.5
SIZE = 17 * U            # 450.5
C = 8.5 * U              # 棋盘中心 225.25
D = 11.7                 # 角落 2x2 方块内，圆心相对方块中心的对角偏移
SPOT_R = 10.6            # 轨道白圆半径
PIECE_R = 13.4           # 停机坪棋子外半径
PIECE_RING_R = 11.6      # 棋子内圈半径
PORT_R = 13.0            # 角落圆孔半径

# ---------------------------------------------------------------- 配色
COLOR = {
    'yellow': '#F5A61E',
    'blue':   '#3955B0',
    'green':  '#307545',
    'red':    '#A8190F',
}
SKY = '#3AADEF'
SKY_DARK = '#399ED6'
CLOUD_SHADE = '#8CD0F2'
RUNWAY = {'red': '#BA1710', 'blue': '#3555B0', 'green': '#2F7C4B', 'yellow': '#F4B01C'}
PIECE_RING = {'yellow': '#EE6F12', 'blue': '#0A12A8', 'red': '#B00706', 'green': '#33793F'}
SPOT_FILL = '#FCFCFC'
SPOT_STROKE = '#D2D2D2'
CYCLE = ['blue', 'green', 'red', 'yellow']       # 外圈 52 格按顺时针循环配色


def ring_color(i):
    return CYCLE[(i - 1) % 4]


def shade(hexcolor, k):
    """把颜色按比例压暗（k < 1 变暗），返回 #RRGGBB。"""
    h = hexcolor.lstrip('#')
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    return '#%02X%02X%02X' % (max(0, int(r * k)), max(0, int(g * k)), max(0, int(b * k)))


def n(v):
    """数字格式化：最多两位小数，去掉多余的 0。"""
    s = f"{v:.2f}".rstrip('0').rstrip('.')
    return '0' if s in ('-0', '') else s


def P(x, y):
    return f"{n(x)},{n(y)}"


# ---------------------------------------------------------------- 结构定义
# 外圈 52 格：矩形格 (起点列, 起点行, 列跨度, 行跨度)，单位=格
RING_RECTS = [
    (1, (8, 0, 1, 2)), (2, (9, 0, 1, 2)), (3, (10, 0, 1, 2)),
    (5, (11, 2, 2, 1)), (6, (11, 3, 2, 1)),
    (9, (13, 4, 1, 2)), (10, (14, 4, 1, 2)),
    (12, (15, 6, 2, 1)), (13, (15, 7, 2, 1)), (14, (15, 8, 2, 1)),
    (15, (15, 9, 2, 1)), (16, (15, 10, 2, 1)),
    (18, (14, 11, 1, 2)), (19, (13, 11, 1, 2)),
    (22, (11, 13, 2, 1)), (23, (11, 14, 2, 1)),
    (25, (10, 15, 1, 2)), (26, (9, 15, 1, 2)), (27, (8, 15, 1, 2)),
    (28, (7, 15, 1, 2)), (29, (6, 15, 1, 2)),
    (31, (4, 14, 2, 1)), (32, (4, 13, 2, 1)),
    (35, (3, 11, 1, 2)), (36, (2, 11, 1, 2)),
    (38, (0, 10, 2, 1)), (39, (0, 9, 2, 1)), (40, (0, 8, 2, 1)),
    (41, (0, 7, 2, 1)), (42, (0, 6, 2, 1)),
    (44, (2, 4, 1, 2)), (45, (3, 4, 1, 2)),
    (48, (4, 3, 2, 1)), (49, (4, 2, 2, 1)),
    (51, (6, 0, 1, 2)), (52, (7, 0, 1, 2)),
]

# 12 个对角双色方块（8 个外角块 + 4 个内角块）
# tris: (颜色, 三个顶点[u])；cells: [(格号, sx, sy)] 圆心 = 方块中心 + (sx*D, sy*D)
# port: (颜色, sx, sy) 角落圆孔
BLOCKS = [
    dict(id='tl-top', tris=[('skyd', [(4, 0), (6, 0), (4, 2)]), ('green', [(6, 0), (6, 2), (4, 2)])],
         cells=[(50, 1, 1)], port=None),
    dict(id='tr-top', tris=[('yellow', [(11, 0), (11, 2), (13, 2)]), ('skyd', [(11, 0), (13, 0), (13, 2)])],
         cells=[(4, -1, 1)], port=('blue', 1, -1)),
    dict(id='r-top', tris=[('red', [(15, 4), (15, 6), (17, 6)]), ('sky', [(15, 4), (17, 4), (17, 6)])],
         cells=[(11, -1, 1)], port=None),
    dict(id='r-bottom', tris=[('blue', [(15, 11), (17, 11), (15, 13)]), ('sky', [(17, 11), (17, 13), (15, 13)])],
         cells=[(17, -1, -1)], port=('green', 1, 1)),
    dict(id='br-bottom', tris=[('yellow', [(11, 15), (13, 15), (11, 17)]), ('sky', [(13, 15), (13, 17), (11, 17)])],
         cells=[(24, -1, -1)], port=None),
    dict(id='bl-bottom', tris=[('green', [(4, 15), (6, 15), (6, 17)]), ('skyd', [(4, 15), (6, 17), (4, 17)])],
         cells=[(30, 1, -1)], port=('red', -1, 1)),
    dict(id='l-bottom', tris=[('blue', [(0, 11), (2, 11), (2, 13)]), ('sky', [(0, 11), (2, 13), (0, 13)])],
         cells=[(37, 1, -1)], port=None),
    dict(id='l-top', tris=[('skyd', [(0, 4), (2, 4), (0, 6)]), ('red', [(2, 4), (2, 6), (0, 6)])],
         cells=[(43, 1, 1)], port=('yellow', -1, -1)),
    dict(id='tl-inner', tris=[('red', [(4, 4), (6, 4), (6, 6)]), ('green', [(4, 4), (6, 6), (4, 6)])],
         cells=[(47, 1, -1), (46, -1, 1)], port=None),
    dict(id='tr-inner', tris=[('red', [(11, 4), (13, 4), (11, 6)]), ('yellow', [(13, 4), (13, 6), (11, 6)])],
         cells=[(7, -1, -1), (8, 1, 1)], port=None),
    dict(id='br-inner', tris=[('yellow', [(11, 11), (13, 11), (13, 13)]), ('blue', [(11, 11), (13, 13), (11, 13)])],
         cells=[(20, 1, -1), (21, -1, 1)], port=None),
    dict(id='bl-inner', tris=[('green', [(4, 11), (6, 11), (4, 13)]), ('blue', [(6, 11), (6, 13), (4, 13)])],
         cells=[(34, -1, -1), (33, 1, 1)], port=None),
]
BLOCK_ORIGIN = {   # 各 2x2 方块左上角（格）
    'tl-top': (4, 0), 'tr-top': (11, 0), 'r-top': (15, 4), 'r-bottom': (15, 11),
    'br-bottom': (11, 15), 'bl-bottom': (4, 15), 'l-bottom': (0, 11), 'l-top': (0, 4),
    'tl-inner': (4, 4), 'tr-inner': (11, 4), 'br-inner': (11, 11), 'bl-inner': (4, 11),
}

# 四色停机坪 (颜色, 起始列, 起始行)
YARDS = [('yellow', 0, 0), ('blue', 13, 0), ('red', 0, 13), ('green', 13, 13)]

# 归位跑道：每条 6 个点（从外圈向中心编号 1..6，第 3 个为「飞跃格」）
# (颜色, 方向, 起点格, 步进)  方向: 'v' 沿列, 'h' 沿行
LANES = [
    dict(color='blue',   dir='v', col=8,  row=2,  step=+1, jump_stripes='red',    jump_orient='v'),
    dict(color='red',    dir='v', col=8,  row=14, step=-1, jump_stripes='blue',   jump_orient='v'),
    dict(color='yellow', dir='h', col=2,  row=8,  step=+1, jump_stripes='green',  jump_orient='h'),
    dict(color='green',  dir='h', col=14, row=8,  step=-1, jump_stripes='yellow', jump_orient='h'),
]

# 跑道（跨越天空的虚线滑行道）：axis 'v' 为竖直（coord=列号），'h' 为水平（coord=行号）
# rot 为飞机旋转角（图形默认朝上），四条跑道的两架飞机统一按「顺时针」方向飞行：
#   左(绿)朝上 / 上(红)朝右 / 右(黄)朝下 / 下(蓝)朝左
RUNWAYS = [
    dict(color='green',  axis='v', coord=4.5,  rot=0),      # 左：两架均朝上
    dict(color='yellow', axis='v', coord=12.5, rot=180),    # 右：两架均朝下
    dict(color='red',    axis='h', coord=4.5,  rot=90),     # 上：两架均朝右
    dict(color='blue',   axis='h', coord=12.5, rot=-90),    # 下：两架均朝左
]

# 云朵（圆 + 矩形并集），坐标为棋盘像素坐标
CLOUD_CIRCLES = [
    (370.5, 260.0, 25.5), (349.5, 267.0, 21.0), (325.5, 270.0, 16.0),
    (304.5, 272.0, 15.0), (284.5, 273.0, 12.0), (265.5, 271.0, 12.0),
    (251.5, 265.0, 10.0),
]
CLOUD_RECT = (250.5, 238.5, 127.0, 30.0, 8.0)   # x, y, w, h, rx

# 天空暗色几何装饰（按原图取样的多边形）
SKY_SHADES = [
    [(4 * U, 0), (6 * U, 0), (4 * U, 2 * U)],
    [(6 * U, 2 * U), (8 * U, 2 * U), (8 * U, 145.5), (2 * U, 192.0), (2 * U, 6 * U)],
    [(9 * U, 2 * U), (11 * U, 2 * U), (11 * U, 115.5), (239.5, 139.5)],
]


# ---------------------------------------------------------------- SVG 片段工具
PLANE_D = ("M0-9.4C1.1-9.4 1.7-8.5 1.7-7.3L1.7-2.5L10.3 1.2C11.1 1.5 11 2.7 10 2.7"
           "L1.7 2.7L1.7 7.6L3.8 8.1C4.3 8.3 4.2 9 3.6 9.1L-3.6 9.1C-4.2 9-4.3 8.3-3.8 8.1"
           "L-1.7 7.6L-1.7 2.7L-10 2.7C-11 2.7-11.1 1.5-10.3 1.2L-1.7-2.5L-1.7-7.3C-1.7-8.5-1.1-9.4 0-9.4Z")


def spot(cx, cy, extra=''):
    return (f'<circle class="spot-dot" cx="{n(cx)}" cy="{n(cy)}" r="{SPOT_R}" '
            f'fill="{SPOT_FILL}" stroke="{SPOT_STROKE}" stroke-width="0.8"{extra}/>')


def jump_spot(cid, cx, cy, stripes, orient, data_color):
    """带彩色条纹的「飞跃格」白圆（条纹长度按圆的弦长计算，无需 clipPath）。"""
    out = []
    out.append(f'<g class="spot spot-jump" id="{cid}" data-color="{data_color}" data-jump="true">')
    out.append('  ' + spot(cx, cy))
    bar = 2.2
    r_in = SPOT_R - 0.45
    for off in (-9.0, -3.0, 3.0, 9.0):
        half = (r_in * r_in - off * off) ** 0.5
        if orient == 'v':      # 竖直条纹（横向跑道上的圆）
            x = cx + off - bar / 2
            y = cy - half
            out.append(f'  <rect x="{n(x)}" y="{n(y)}" width="{bar}" height="{n(half * 2)}" rx="1" fill="{RUNWAY[stripes]}"/>')
        else:                  # 水平条纹（纵向跑道上的圆）
            x = cx - half
            y = cy + off - bar / 2
            out.append(f'  <rect x="{n(x)}" y="{n(y)}" width="{n(half * 2)}" height="{bar}" rx="1" fill="{RUNWAY[stripes]}"/>')
    out.append('</g>')
    return out


# ---------------------------------------------------------------- 构建 SVG
def build():
    o = []
    A = o.append

    A('<?xml version="1.0" encoding="UTF-8"?>')
    A(f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
      f'viewBox="0 0 {n(SIZE)} {n(SIZE)}" width="901" height="901" role="img" aria-label="飞行棋棋盘">')
    A('  <title>飞行棋棋盘</title>')
    A('  <desc>按参考图重建的纯矢量飞行棋棋盘：17×17 格；外圈 52 格、四色归位跑道各 6 格、四角停机坪与圆孔、四条飞机跑道。</desc>')

    # ---------------- defs
    A('  <defs>')
    A(f'    <path id="plane" d="{PLANE_D}"/>')
    # 轨道白圆柔和投影
    A('    <filter id="spot-shadow" x="-6%" y="-6%" width="112%" height="114%" color-interpolation-filters="sRGB">')
    A('      <feGaussianBlur in="SourceAlpha" stdDeviation="1.1" result="b"/>')
    A('      <feOffset in="b" dx="0" dy="1.25" result="o"/>')
    A('      <feComponentTransfer in="o" result="s"><feFuncA type="linear" slope="0.42"/></feComponentTransfer>')
    A('      <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge>')
    A('    </filter>')
    # 停机坪棋子投影
    A('    <filter id="piece-shadow" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">')
    A('      <feGaussianBlur in="SourceAlpha" stdDeviation="1.3" result="b"/>')
    A('      <feOffset in="b" dx="0.4" dy="1.7" result="o"/>')
    A('      <feComponentTransfer in="o" result="s"><feFuncA type="linear" slope="0.5"/></feComponentTransfer>')
    A('      <feMerge><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge>')
    A('    </filter>')
    # 云朵
    A('    <g id="cloud-shape">')
    for cx, cy, r in CLOUD_CIRCLES:
        A(f'      <circle cx="{n(cx)}" cy="{n(cy)}" r="{n(r)}"/>')
    rx, ry, rw, rh, rr = CLOUD_RECT
    A(f'      <rect x="{n(rx)}" y="{n(ry)}" width="{n(rw)}" height="{n(rh)}" rx="{n(rr)}"/>')
    A('    </g>')
    A('    <clipPath id="cloud-clip">')
    for cx, cy, r in CLOUD_CIRCLES:
        A(f'      <circle cx="{n(cx)}" cy="{n(cy)}" r="{n(r)}"/>')
    A(f'      <rect x="{n(rx)}" y="{n(ry)}" width="{n(rw)}" height="{n(rh)}" rx="{n(rr)}"/>')
    A('    </clipPath>')
    A('  </defs>')

    A('  <g id="board">')

    # ---------------- 天空
    A(f'    <rect id="sky" x="0" y="0" width="{n(SIZE)}" height="{n(SIZE)}" fill="{SKY}"/>')
    A(f'    <g id="sky-shades" fill="{SKY_DARK}">')
    for poly in SKY_SHADES:
        A('      <polygon points="' + ' '.join(P(x, y) for x, y in poly) + '"/>')
    A('    </g>')

    # ---------------- 云朵
    A('    <g id="cloud">')
    A(f'      <use xlink:href="#cloud-shape" href="#cloud-shape" fill="{CLOUD_SHADE}"/>')
    A('      <g clip-path="url(#cloud-clip)">')
    A(f'        <use xlink:href="#cloud-shape" href="#cloud-shape" fill="#FFFFFF" transform="translate(0,-4.2)"/>')
    A('      </g>')
    A('    </g>')

    # ---------------- 跑道（虚线 + 飞机）
    A('    <g id="runways">')
    bar_len, bar_thick = 9.4, 2.3
    # (组中心相对跑道交点的偏移, 该组短线数量)；组内短线间距 6.2
    offsets = [(-61.2, 3), (-20.7, 2), (20.7, 2), (61.2, 3)]
    for rw in RUNWAYS:
        col = RUNWAY[rw['color']]
        base = rw['coord'] * U
        A(f'      <g class="runway" id="runway-{rw["color"]}" fill="{col}">')
        for t, cnt in offsets:
            for k in range(cnt):
                d = t + (k - (cnt - 1) / 2) * 6.2
                if rw['axis'] == 'v':
                    x = base - bar_len / 2
                    y = C + d - bar_thick / 2
                    A(f'        <rect x="{n(x)}" y="{n(y)}" width="{bar_len}" height="{bar_thick}" rx="1.1"/>')
                else:
                    x = C + d - bar_thick / 2
                    y = base - bar_len / 2
                    A(f'        <rect x="{n(x)}" y="{n(y)}" width="{bar_thick}" height="{bar_len}" rx="1.1"/>')
        # 飞机（同一跑道的两架朝向一致，整体呈顺时针）
        for side in (-1, 1):
            if rw['axis'] == 'v':
                px, py = base, C + side * 39.5
            else:
                px, py = C + side * 39.5, base
            rot = rw['rot']
            tr = f'translate({n(px)},{n(py)})' + (f' rotate({rot})' if rot else '')
            A(f'        <use class="runway-plane" xlink:href="#plane" href="#plane" transform="{tr}"/>')
        A('      </g>')
    A('    </g>')

    # ---------------- 对角双色方块
    A('    <g id="blocks">')
    ports = []
    block_spots = {}
    for b in BLOCKS:
        bx, by = BLOCK_ORIGIN[b['id']]
        cxu, cyu = bx + 1, by + 1
        A(f'      <g class="block" id="block-{b["id"]}">')
        for ckey, pts in b['tris']:
            fill = {'sky': SKY, 'skyd': SKY_DARK}.get(ckey) or COLOR[ckey]
            A(f'        <polygon points="{" ".join(P(x * U, y * U) for x, y in pts)}" fill="{fill}"/>')
        A('      </g>')
        for idx, sx, sy in b['cells']:
            block_spots[idx] = (cxu * U + sx * D, cyu * U + sy * D)
        if b['port']:
            pcol, sx, sy = b['port']
            ports.append((pcol, cxu * U + sx * D, cyu * U + sy * D))
    A('    </g>')

    # ---------------- 外圈矩形格
    A('    <g id="ring-cells">')
    for i, (c0, r0, cw, rh) in RING_RECTS:
        col = ring_color(i)
        A(f'      <rect class="cell ring-cell" id="cell-{i}" data-ring="{i}" data-color="{col}" '
          f'x="{n(c0 * U)}" y="{n(r0 * U)}" width="{n(cw * U)}" height="{n(rh * U)}" fill="{COLOR[col]}"/>')
    A('    </g>')

    # ---------------- 归位跑道底色
    A('    <g id="home-lanes">')
    for ln in LANES:
        col = COLOR[ln['color']]
        back = -4 if ln['step'] < 0 else 0     # 5 格底色（第 6 个点落在中央三角内）；逆向跑道要往回退 4 格，否则会画到 viewBox 外
        if ln['dir'] == 'v':
            lx, ly, lw, lh = ln['col'] * U, (ln['row'] + back) * U, U, 5 * U
        else:
            lx, ly, lw, lh = (ln['col'] + back) * U, ln['row'] * U, 5 * U, U
        A(f'      <rect class="lane" id="lane-{ln["color"]}" data-color="{ln["color"]}" '
          f'x="{n(lx)}" y="{n(ly)}" width="{n(lw)}" height="{n(lh)}" fill="{col}"/>')
    A('    </g>')

    # ---------------- 中央 3x3 方块（四个三角形）
    A('    <g id="center">')
    c0, c1 = 7 * U, 10 * U
    tris = [('blue', [(c0, c0), (c1, c0), (C, C)]),        # 上：蓝
            ('green', [(c1, c0), (c1, c1), (C, C)]),       # 右：绿
            ('red', [(c1, c1), (c0, c1), (C, C)]),         # 下：红
            ('yellow', [(c0, c1), (c0, c0), (C, C)])]      # 左：黄
    for ckey, pts in tris:
        A(f'      <polygon class="center-tri" id="center-{ckey}" data-color="{ckey}" '
          f'points="{" ".join(P(x, y) for x, y in pts)}" fill="{COLOR[ckey]}"/>')
    A('    </g>')

    # ---------------- 角落圆孔
    A('    <g id="ports">')
    for pcol, px, py in ports:
        A(f'      <circle class="port" id="port-{pcol}" data-color="{pcol}" cx="{n(px)}" cy="{n(py)}" r="{PORT_R}" '
          f'fill="{COLOR[pcol]}" stroke="{shade(COLOR[pcol], 0.74)}" stroke-width="2"/>')
    A('    </g>')

    # ---------------- 白圆点位（外圈 52 + 归位跑道 24）
    A('    <g id="spots" filter="url(#spot-shadow)">')
    A('      <g id="ring-spots">')
    all_spots = dict(block_spots)
    for i, (c0, r0, cw, rh) in RING_RECTS:
        all_spots[i] = ((c0 + cw / 2) * U, (r0 + rh / 2) * U)
    assert sorted(all_spots) == list(range(1, 53)), 'ring spots must be 1..52'
    for i in range(1, 53):
        cx, cy = all_spots[i]
        col = ring_color(i)
        A(f'        <g class="spot spot-ring" id="ring-{i}" data-ring="{i}" data-color="{col}">' + spot(cx, cy) + '</g>')
    A('      </g>')
    A('      <g id="home-spots">')
    for ln in LANES:
        for k in range(6):
            if ln['dir'] == 'v':
                cx, cy = (ln['col'] + 0.5) * U, (ln['row'] + ln['step'] * k + 0.5) * U
            else:
                cx, cy = (ln['col'] + ln['step'] * k + 0.5) * U, (ln['row'] + 0.5) * U
            cid = f'home-{ln["color"]}-{k + 1}'
            if k == 2:   # 第 3 个点为带条纹的飞跃格
                o.extend('        ' + s for s in jump_spot(cid, cx, cy, ln['jump_stripes'], ln['jump_orient'], ln['color']))
            else:
                A(f'        <g class="spot" id="{cid}" data-color="{ln["color"]}">' + spot(cx, cy) + '</g>')
    A('      </g>')
    A('    </g>')

    # ---------------- 停机坪与棋子
    A('    <g id="yards">')
    for ycol, c0, r0 in YARDS:
        A(f'      <rect class="yard" id="yard-{ycol}" data-color="{ycol}" x="{n(c0 * U)}" y="{n(r0 * U)}" '
          f'width="{n(4 * U)}" height="{n(4 * U)}" fill="{COLOR[ycol]}"/>')
    A('    </g>')
    A('    <g id="yard-pieces" filter="url(#piece-shadow)">')
    for ycol, c0, r0 in YARDS:
        ring = PIECE_RING[ycol]
        A(f'      <g class="yard-set" id="planes-{ycol}" data-color="{ycol}">')
        for j, (ox, oy) in enumerate(((26, 26), (80, 26), (26, 80), (80, 80)), 1):
            px, py = c0 * U + ox, r0 * U + oy
            A(f'        <g class="yard-piece" id="plane-{ycol}-{j}" transform="translate({n(px)},{n(py)})">')
            A(f'          <circle r="{PIECE_R}" fill="#FFFFFF" stroke="#DADADA" stroke-width="0.8"/>')
            A(f'          <circle r="{PIECE_RING_R}" fill="none" stroke="{ring}" stroke-width="2.3"/>')
            A(f'          <use xlink:href="#plane" href="#plane" transform="scale(0.78)" fill="{ring}"/>')
            A('        </g>')
        A('      </g>')
    A('    </g>')

    A('  </g>')
    A('</svg>')
    return '\n'.join(o) + '\n'


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'feixingqi-board.svg')
    svg = build()
    with open(out_path, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(svg)
    print(f'written: {out_path} ({len(svg)} bytes)')
