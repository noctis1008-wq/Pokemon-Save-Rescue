// 回帰テスト: node --test tests/
// 解析(ブロック表・チェックサム・位置合わせ・PK6 の復号・走査)と出力(main・boxdata.bin)の結果が
// tests/expected.json(個数とハッシュだけを記録)から変わっていないことを確かめる。
// 意図して結果を変えたときは node tests/update-expected.js で作り直す。
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const H=require('./harness');
const expected=JSON.parse(fs.readFileSync(path.join(__dirname,'expected.json'),'utf8'));
const files=H.saveFiles();

test('テスト対象のセーブがある(templates/ の空のセーブ)',()=>{
  assert.ok(files.some(f=>f.name.startsWith('templates/')),'templates/main_xy などが見つかりません');
});

for(const f of files){
  const vars=H.variants(fs.readFileSync(f.path));
  for(const [kind,bytes] of Object.entries(vars)){
    const key=f.name+'#'+kind;
    test(`${key}: 解析と出力の結果が変わっていない`,async()=>{
      assert.ok(expected[key],`${key} の期待値がありません(node tests/update-expected.js で作成)`);
      const {summary,result}=await H.summarize(bytes);
      assert.deepEqual(summary,expected[key]);
      // 復号した個体を暗号化し直すと、セーブ上のバイト列と一致する
      for(const h of result.rawHits.filter(h=>h.checksumValid)){
        const raw=result.scanInput.subarray(h.offset,h.offset+232);
        assert.deepEqual(encryptPK(h.data),new Uint8Array(raw),`offset ${h.offset} の再暗号化`);
      }
      // 無事なセーブ(元のまま・回転)は、すべてのブロックのチェックサムが一致する
      if(f.name.startsWith('templates/')&&(kind==='orig'||kind==='rot'))assert.equal(result.l6.okCount,result.l6.blocks.length);
    });
  }
}

test('画面側で少しずつ走査した結果(scanChunked)は scan() と同じ',async()=>{
  H.load();
  for(const f of files.slice(0,2)){
    const input=new Uint8Array(fs.readFileSync(f.path));
    let calls=0;const a=scan(input,6,721),b=await scanChunked(input,6,721,()=>calls++);
    assert.equal(H.digest(a),H.digest(b));
    assert.ok(calls>1,'進み具合が知らされていない');
  }
});

test('PK6 の暗号化と復号は逆の関係',()=>{
  H.load();
  for(let sv=0;sv<32;sv++){
    const d=new Uint8Array(232);for(let i=0;i<232;i++)d[i]=(i*37+sv)&255;
    const ec=(sv<<13)|0x1234;d[0]=ec&255;d[1]=(ec>>>8)&255;d[2]=(ec>>>16)&255;d[3]=(ec>>>24)&255;
    const enc=encryptPK(d),dec=new Uint8Array(enc);crypt(dec,8,232,ec);inverseShuffle(dec.subarray(8,232),(ec>>>13)&31);
    assert.deepEqual(dec,d,`sv=${sv}`);
  }
});

// v85: ブロック表(末尾)が消えた X・Y / ORAS の main でも、標準の配置とみなして救出の main を作れる
test('ブロック表が消えたセーブは標準の配置とみなし、救出の main を作れる(ボックスの位置も同じ)',async()=>{
  H.load();
  for(const f of files.filter(f=>/main_oras$|main_xy$|test\/main$/.test(f.name))){
    const orig=new Uint8Array(fs.readFileSync(f.path)),n=orig.length;
    if(n!==0x76000&&n!==0x65600)continue;
    const wiped=orig.slice();wiped.fill(0,n-0x200,n);   // フッター(ブロック表)を消す
    const a=H.analyzeBytes(orig),b=H.analyzeBytes(wiped);
    assert.ok(b.l6&&b.l6.assumed,`${f.name}: 標準の配置とみなしていない`);
    assert.equal(b.l6.game,a.l6.game,`${f.name}: ゲームの判定`);
    assert.equal(b.l6.pcBase,a.l6.pcBase,`${f.name}: PC ボックスの位置`);
    assert.deepEqual(b.l6.blocks.map(x=>[x.orig,x.len]),a.l6.blocks.map(x=>[x.orig,x.len]),`${f.name}: ブロックの並び`);
    assert.equal(b.hits.length,a.hits.length,`${f.name}: 見つかるポケモンの数`);
    const mk=async r=>new Uint8Array((await buildRescueMain({game:r.l6.game,bag:null,money:null,selected:r.hits,input:r.input,l6:r.l6,includeEgg:null})).data);
    const ma=await mk(a),mb=await mk(b),pc=a.l6.blocks.find(x=>x.len===0x34AD0);
    assert.deepEqual(mb.subarray(pc.orig,pc.orig+pc.len),ma.subarray(pc.orig,pc.orig+pc.len),`${f.name}: 救出した main のボックスが同じ`);
    const v=verifyMain(mb);assert.equal(v.ok,v.total,`${f.name}: 作った main のチェックサム`);
  }
  // サイズが合わない・表の印がずれて残っているときは、従来どおり標準の配置とはみなさない
  const t=new Uint8Array(fs.readFileSync(files.find(f=>/main_oras$/.test(f.name)).path));
  assert.equal(assumedGen6Layout(t.slice(0,t.length-0x9000)),null);
  assert.equal(assumedGen6Layout(H.variants(t).shift),null);
});

test('v87: ブロック表が消えても、ふしぎなおくりものの「受け取った」しるしは元のまま戻す(まだ受け取っていないカードに配達員が来る)',async()=>{
  H.load();
  const f=files.find(f=>/main_gift$/.test(f.name));if(!f)return;
  const orig=new Uint8Array(fs.readFileSync(f.path)),n=orig.length;
  const wiped=orig.slice();wiped.fill(0,n-0x200,n);
  const a=H.analyzeBytes(orig),b=H.analyzeBytes(wiped);
  assert.ok(b.l6.assumed);
  assert.ok(b.gift&&b.gift.ok&&b.gift.unverified,'いつもの位置のブロックを使っていない');
  assert.deepEqual(b.gift.bytes,a.gift.bytes);
  const gb=b.l6.blocks[41];
  const {data}=await buildRescueMain({game:b.l6.game,bag:null,money:null,selected:b.hits,input:b.input,l6:b.l6,includeEgg:null,gift:b.gift});
  assert.deepEqual(new Uint8Array(data).subarray(gb.orig,gb.orig+gb.len),a.gift.bytes);
  // カードが 1 枚でも読めなければ、従来どおりファイル全体から探す
  const broken=wiped.slice();broken[gb.orig+0x100+0x51]=9;
  assert.equal(H.analyzeBytes(broken).gift.ok,false);
});
