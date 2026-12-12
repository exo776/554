import struct, sys

def parse_axml(path):
    data = open(path,'rb').read()
    # header
    assert struct.unpack('<H', data[0:2])[0] == 0x0003, "not axml"
    # string pool chunk at offset 8
    # chunks
    off = 8
    strings = []
    res_ids = []
    out = []
    def read_len(data, off):
        n = struct.unpack('<H', data[off:off+2])[0]
        if n & 0x8000:
            n = ((n & 0x7fff) << 16) | struct.unpack('<H', data[off+2:off+4])[0]
            return n, off+4
        return n, off+2
    # find string pool
    chunks = []
    total = struct.unpack('<I', data[4:8])[0]
    o = 8
    while o < total:
        ctype, hsize, csize = struct.unpack('<HHI', data[o:o+8])
        chunks.append((o, ctype, hsize, csize))
        if csize == 0: break
        o += csize
    # string pool is chunk type 0x0001
    for (o, ctype, hsize, csize) in chunks:
        if ctype == 0x0001:
            scount, style_count, flags, sstart, stystart = struct.unpack('<IIIII', data[o+8:o+28])
            utf8 = (flags & 0x100) != 0
            offs = struct.unpack('<%dI'%scount, data[o+28:o+28+4*scount])
            base = o + sstart
            for i in range(scount):
                p = base + offs[i]
                if utf8:
                    # skip u16 len
                    p2 = p
                    # utf16 length
                    l, p2 = read_len(data, p2)
                    l2, p2 = read_len(data, p2)
                    s = data[p2:p2+l2].decode('utf-8','replace')
                else:
                    l, p2 = read_len(data, p)
                    s = data[p2:p2+l*2].decode('utf-16le','replace')
                strings.append(s)
            break
    # resource map
    for (o, ctype, hsize, csize) in chunks:
        if ctype == 0x0180:
            n = (csize - hsize)//4
            res_ids = list(struct.unpack('<%dI'%n, data[o+hsize:o+hsize+4*n]))
    # parse xml elements
    def get_str(idx):
        if 0 <= idx < len(strings): return strings[idx]
        return ''
    for (o, ctype, hsize, csize) in chunks:
        if ctype != 0x0102: continue
        # xml start element
        ns, name, attr_start, attr_size, attr_count = struct.unpack('<IIHHH', data[o+16:o+32])
        line = struct.unpack('<I', data[o+8:o+12])[0]
        tag = get_str(name)
        attrs = []
        aoff = o + 16 + attr_start
        for a in range(attr_count):
            ao = aoff + a*attr_size
            ans, aname, araw, atyp, adata = struct.unpack('<IIIHB', data[ao:ao+15])
            # value is 4 bytes at ao+15
            val = struct.unpack('<I', data[ao+15:ao+19])[0] if attr_size>=20 else 0
            name_s = get_str(aname)
            if atyp == 0x03:
                v = get_str(adata)
            elif atyp == 0x01:
                rid = res_ids[adata] if adata < len(res_ids) else 0
                v = '@0x%08x'%rid
            elif atyp == 0x12:
                v = 'true' if adata else 'false'
            elif atyp in (0x10,0x11):
                v = adata
            else:
                v = adata
            attrs.append((name_s, v))
        out.append((tag, attrs))
        if tag == 'manifest':
            for (n,v) in attrs:
                print('MANIFEST', n, '=', v)
    # print all tags with interesting attrs
    for tag, attrs in out:
        if tag in ('application','activity','service','receiver','provider','uses-permission','uses-permission-sdk-23','meta-data','uses-feature'):
            print(f'<{tag}>', ' '.join(f'{n}="{v}"' for n,v in attrs if n in ('android:name','android:permission','android:exported','android:authorities','android:process','android:value','android:label','android:resource','android:targetActivity','android:foregroundServiceType')))

parse_axml(sys.argv[1])
