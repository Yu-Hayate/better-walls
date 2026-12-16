/**
 * Custom Collision
 * Per-tile wall masks for MakeCode Arcade tilemaps.
 *
 * Give a tile a small "wall image" (4x4 recommended). Each pixel of the wall image
 * covers one part of the tile (8x8 tile -> 2x2 px per pixel, 16x16 tile -> 4x4 px per pixel).
 *
 *   transparent : no wall
 *   red         : wall from every direction
 *   white       : wall only from the TOP    (one-way floor / platform)
 *   pink        : wall only from the BOTTOM (one-way ceiling)
 *   orange      : wall only from the LEFT   (blocks sprites coming from the left)
 *   yellow      : wall only from the RIGHT  (blocks sprites coming from the right)
 *   any other   : normal wall (every direction)
 *
 * Tiles without a wall image have no collision at all.
 * Sprites opt in with "enable custom collisions"; they then ignore the built-in tilemap walls.
 */

//% weight=100 color=#d9534f icon="\uf0c9" block="Custom Collision"
namespace customCollision {
    const SOLID = 0
    const ONLY_TOP = 1
    const ONLY_BOTTOM = 2
    const ONLY_LEFT = 3
    const ONLY_RIGHT = 4
    const NO_WALL = -1

    const D_RIGHT = 0
    const D_LEFT = 1
    const D_DOWN = 2
    const D_UP = 3

    const NONE = 123456789
    const EPS = 0.01

    class Rule {
        constructor(public tile: Image, public mask: Image) { }
    }

    let rules: Rule[] = []
    let cacheKeys: number[] = []
    let cacheMasks: Image[] = []
    let cacheMap: any = null
    let kinds: number[] = []
    let singles: Sprite[] = []
    let installed = false
    let frame = 0
    let hits: number[][] = [] // [col, row] of the tiles found by the last findLimit

    function install() {
        if (installed) return
        installed = true
        game.addScenePushHandler(registerUpdate)
        registerUpdate()
    }

    // Same priority as physics and character animations. Handlers with equal priority run
    // in the order they were added, so adding this one at load time gives:
    // physics -> custom collisions -> character animations
    function registerUpdate() {
        game.currentScene().eventContext.registerFrameHandler(scene.PHYSICS_PRIORITY, function () {
            update()
        })
    }

    // ------------------------------------------------------------------ public blocks

    /**
     * Set (or change) the wall image of a tile. Can be called at any time.
     * @param tile the tile to give walls to
     * @param wall the wall image (4x4 recommended)
     */
    //% blockId=customCollision_setWallImage
    //% block="set wall image of $tile to $wall"
    //% tile.shadow=tileset_tile_picker tile.decompileIndirectFixedInstances=true
    //% wall.shadow=screen_image_picker
    //% weight=100
    export function setWallImage(tile: Image, wall: Image) {
        for (const r of rules) {
            if (r.tile.equals(tile)) {
                r.mask = wall
                resetCache()
                return
            }
        }
        rules.push(new Rule(tile, wall))
        resetCache()
    }

    /**
     * Remove the wall image of a tile (the tile no longer collides).
     */
    //% blockId=customCollision_clearWallImage
    //% block="clear wall image of $tile"
    //% tile.shadow=tileset_tile_picker tile.decompileIndirectFixedInstances=true
    //% weight=90
    export function clearWallImage(tile: Image) {
        for (let i = 0; i < rules.length; i++) {
            if (rules[i].tile.equals(tile)) {
                rules.removeAt(i)
                break
            }
        }
        resetCache()
    }

    /**
     * Make a sprite use (or stop using) the custom tile collisions.
     * While enabled, the sprite ignores the normal tilemap walls.
     */
    //% blockId=customCollision_enableSprite
    //% block="enable custom collisions for $sprite $on"
    //% sprite.shadow=variables_get sprite.defl=mySprite
    //% on.shadow=toggleOnOff on.defl=true
    //% weight=80
    export function enableForSprite(sprite: Sprite, on: boolean) {
        if (on) {
            if (singles.indexOf(sprite) < 0) singles.push(sprite)
            sprite.data["ccs"] = false
        } else {
            const i = singles.indexOf(sprite)
            if (i >= 0) singles.removeAt(i)
            sprite.setFlag(SpriteFlag.GhostThroughWalls, false)
        }
    }

    /**
     * Use the custom tile collisions for every sprite of a kind.
     */
    //% blockId=customCollision_enableKind
    //% block="enable custom collisions for all sprites of kind $kind"
    //% kind.shadow=spritekind
    //% weight=70
    export function enableForKind(kind: number) {
        if (kinds.indexOf(kind) < 0) kinds.push(kind)
    }

    /**
     * True if the sprite is pressed against a custom wall in the given direction.
     */
    //% blockId=customCollision_isTouching
    //% block="$sprite is touching wall $direction"
    //% sprite.shadow=variables_get sprite.defl=mySprite
    //% weight=60
    export function isTouchingWall(sprite: Sprite, direction: CollisionDirection): boolean {
        const m = sprite.data["cch"]
        if (!m) return false
        let bit = 1
        if (direction == CollisionDirection.Top) bit = 2
        else if (direction == CollisionDirection.Right) bit = 4
        else if (direction == CollisionDirection.Bottom) bit = 8
        return (m & bit) != 0
    }

    // ------------------------------------------------------------------ internals

    function resetCache() {
        cacheKeys = []
        cacheMasks = []
    }

    function classify(c: number): number {
        if (c == 0) return NO_WALL
        if (c == 1) return ONLY_TOP
        if (c == 3) return ONLY_BOTTOM
        if (c == 4) return ONLY_LEFT
        if (c == 5) return ONLY_RIGHT
        return SOLID // red (2) and every other colour
    }

    function maskAt(tm: any, col: number, row: number): Image {
        if (tm !== cacheMap) {
            cacheMap = tm
            resetCache()
        }
        const loc = tiles.getTileLocation(col, row)
        const index = loc.tileSet
        const at = cacheKeys.indexOf(index)
        if (at >= 0) return cacheMasks[at]
        let found: Image = null
        const img = tiles.getTileImage(loc)
        if (img) {
            for (const r of rules) {
                if (r.tile.equals(img)) {
                    found = r.mask
                    break
                }
            }
        }
        cacheKeys.push(index)
        cacheMasks.push(found)
        return found
    }

    function has(v: number) {
        return Math.abs(v) < NONE
    }

    /**
     * Looks through the area [x0,x1) x [y0,y1) for walls that block movement in `dir`.
     * Returns the nearest blocking edge (cell left/right/top/bottom), or +-NONE if none.
     * `prev` is the sprite's leading edge before the move; only walls it was
     * on the correct side of can block it (so one-way walls and embedded sprites behave).
     */
    function findLimit(dir: number, x0: number, y0: number, x1: number, y1: number, prev: number): number {
        const tm: any = game.currentScene().tileMap
        const inc = dir == D_RIGHT || dir == D_DOWN
        let best = inc ? NONE : -NONE
        hits = []
        if (!tm || x1 <= x0 || y1 <= y0) return best

        const T = tileSize()
        if (T <= 0) return best
        const cols = Math.idiv(tm.areaWidth(), T)
        const rows = Math.idiv(tm.areaHeight(), T)

        const c0 = Math.max(0, Math.floor(x0 / T))
        const c1 = Math.min(cols - 1, Math.floor((x1 - 0.001) / T))
        const r0 = Math.max(0, Math.floor(y0 / T))
        const r1 = Math.min(rows - 1, Math.floor((y1 - 0.001) / T))

        for (let c = c0; c <= c1; c++) {
            for (let r = r0; r <= r1; r++) {
                const mask = maskAt(tm, c, r)
                if (!mask) continue
                const cw = T / mask.width
                const ch = T / mask.height
                for (let sy = 0; sy < mask.height; sy++) {
                    const cy0 = r * T + sy * ch
                    const cy1 = cy0 + ch
                    if (cy1 <= y0 || cy0 >= y1) continue
                    for (let sx = 0; sx < mask.width; sx++) {
                        const cx0 = c * T + sx * cw
                        const cx1 = cx0 + cw
                        if (cx1 <= x0 || cx0 >= x1) continue
                        const kind = classify(mask.getPixel(sx, sy))
                        if (kind == NO_WALL) continue
                        let edge = NONE
                        if (dir == D_RIGHT) {
                            if ((kind == SOLID || kind == ONLY_LEFT) && cx0 >= prev - EPS) edge = cx0
                        } else if (dir == D_LEFT) {
                            if ((kind == SOLID || kind == ONLY_RIGHT) && cx1 <= prev + EPS) edge = cx1
                        } else if (dir == D_DOWN) {
                            if ((kind == SOLID || kind == ONLY_TOP) && cy0 >= prev - EPS) edge = cy0
                        } else {
                            if ((kind == SOLID || kind == ONLY_BOTTOM) && cy1 <= prev + EPS) edge = cy1
                        }
                        if (edge == NONE) continue
                        if (inc ? edge < best : edge > best) {
                            best = edge
                            hits = [[c, r]]
                        } else if (edge == best) {
                            hits.push([c, r])
                        }
                    }
                }
            }
        }
        return best
    }

    function tileSize(): number {
        const l = tiles.getTileLocation(0, 0)
        return Math.round(l.x * 2)
    }

    function update() {
        if (rules.length == 0) return
        const T = tileSize()
        if (T <= 0) return
        frame++

        for (let i = singles.length - 1; i >= 0; i--) {
            if (singles[i].flags & sprites.Flag.Destroyed) singles.removeAt(i)
            else process(singles[i], T)
        }
        for (const k of kinds) {
            for (const s of sprites.allOfKind(k)) process(s, T)
        }
    }

    // same call the engine makes: drives "is hitting wall", "on hits wall" and tile hit events
    function report(s: Sprite, direction: CollisionDirection, found: number[][]) {
        const tm = game.currentScene().tileMap
        const done: number[] = [] // once per tile type, like the engine
        for (const h of found) {
            const obstacle = tm.getObstacle(h[0], h[1])
            if (done.indexOf(obstacle.tileIndex) >= 0) continue
            done.push(obstacle.tileIndex)
            s.registerObstacle(direction, obstacle, tm)
        }
    }

    function process(s: Sprite, T: number) {
        if (s.data["ccf"] == frame) return
        s.data["ccf"] = frame
        s.setFlag(SpriteFlag.GhostThroughWalls, true) // turn off built-in wall collisions

        const w = s.width
        const h = s.height
        let nx = s.left
        let ny = s.top
        let hitX: number[][] = null
        let hitY: number[][] = null
        let dirX: CollisionDirection
        let dirY: CollisionDirection

        const bounce = !!(s.flags & sprites.Flag.BounceOnWall)

        if (!s.data["ccs"]) {
            s.data["ccs"] = true
        } else {
            const px: number = s.data["ccx"]
            const py: number = s.data["ccy"]
            // treat big jumps (setPosition / teleport) as no movement to sweep through
            if (Math.abs(nx - px) < T * 2 && Math.abs(ny - py) < T * 2) {
                // ---- horizontal, at the previous y
                if (nx > px) {
                    const lim = findLimit(D_RIGHT, px + w - EPS, py, nx + w, py + h, px + w)
                    if (has(lim)) {
                        nx = lim - w
                        if (s.vx > 0) s.vx = bounce ? -s.vx : 0
                        hitX = hits
                        dirX = CollisionDirection.Right
                    }
                } else if (nx < px) {
                    const lim = findLimit(D_LEFT, nx, py, px + EPS, py + h, px)
                    if (has(lim)) {
                        nx = lim
                        if (s.vx < 0) s.vx = bounce ? -s.vx : 0
                        hitX = hits
                        dirX = CollisionDirection.Left
                    }
                }
                // ---- vertical, at the resolved x
                if (ny > py) {
                    const lim = findLimit(D_DOWN, nx, py + h - EPS, nx + w, ny + h, py + h)
                    if (has(lim)) {
                        ny = lim - h
                        if (s.vy > 0) s.vy = bounce ? -s.vy : 0
                        hitY = hits
                        dirY = CollisionDirection.Bottom
                    }
                } else if (ny < py) {
                    const lim = findLimit(D_UP, nx, ny, nx + w, py + EPS, py)
                    if (has(lim)) {
                        ny = lim
                        if (s.vy < 0) s.vy = bounce ? -s.vy : 0
                        hitY = hits
                        dirY = CollisionDirection.Top
                    }
                }
                s.left = nx
                s.top = ny
            }
        }

        // touching flags (1 left, 2 top, 4 right, 8 bottom)
        let m = 0
        if (has(findLimit(D_LEFT, nx - 1, ny, nx, ny + h, nx))) m |= 1
        if (has(findLimit(D_UP, nx, ny - 1, nx + w, ny, ny))) m |= 2
        if (has(findLimit(D_RIGHT, nx + w, ny, nx + w + 1, ny + h, nx + w))) m |= 4
        if (has(findLimit(D_DOWN, nx, ny + h, nx + w, ny + h + 1, ny + h))) m |= 8
        s.data["cch"] = m

        // fire the built-in wall events last, so handlers can change velocity or position
        if (hitX) report(s, dirX, hitX)
        if (hitY) report(s, dirY, hitY)
        if ((hitX || hitY) && (s.flags & sprites.Flag.DestroyOnWall)) s.destroy()

        s.data["ccx"] = s.left
        s.data["ccy"] = s.top
    }

    // must stay at load time (and below the variables) so it is added before any animation
    install()
}
