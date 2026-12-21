if(typeof globalThis.global==="undefined"){globalThis.global=globalThis;}if(typeof globalThis.__DEV__==="undefined"){globalThis.__DEV__=false;}if(typeof globalThis.process==="undefined"){globalThis.process={env:{NODE_ENV:"production"},platform:"ios",version:""};}if(typeof globalThis.setImmediate==="undefined"){globalThis.setImmediate=function(fn,...a){return setTimeout(fn,0,...a)};globalThis.clearImmediate=function(id){clearTimeout(id)};}
(()=>{var ee=Object.defineProperty;var te=(e)=>e;function ne(e,t){this[e]=te.bind(null,t)}var re=(e,t)=>{for(var n in t)ee(e,n,{get:t[n],enumerable:!0,configurable:!0,set:ne.bind(t,n)})};var A={};re(A,{createCounterApp:()=>_e,runDefaultQAFlow:()=>Ee});function D(e={},...t){return{type:"View",...e,children:t.flat().filter(Boolean)}}function y(e={},...t){return D({...e,style:{flexDirection:"column",...e.style??{}}},...t)}function S(e={},...t){return D({...e,style:{flexDirection:"row",...e.style??{}}},...t)}function m(e,t={}){return{type:"Text",text:String(e??""),...t,children:[]}}function C({title:e,onPress:t,testID:n,style:r={},textStyle:s={},...i}){return{type:"Button",testID:n,accessibilityLabel:i.accessibilityLabel??e,onPress:t,style:{paddingVertical:12,paddingHorizontal:16,borderRadius:12,backgroundColor:"#007AFF",alignItems:"center",...r},...i,children:[m(e,{style:{color:"#FFFFFF",fontSize:16,fontWeight:"600",...s}})]}}function L({value:e="",placeholder:t="",onChangeText:n,testID:r,style:s={},...i}){return{type:"TextInput",testID:r,text:e,placeholder:t,onChangeText:n,style:{paddingVertical:10,paddingHorizontal:12,borderRadius:10,backgroundColor:"#F2F2F7",borderColor:"#D1D1D6",borderWidth:1,fontSize:15,color:"#1C1C1E",...s},...i,children:[]}}function N({scrollOffset:e=0,onScroll:t,style:n={},...r},...s){return{type:"ScrollView",scrollOffset:e,onScroll:t,style:{overflow:"hidden",flexDirection:"column",...n},...r,children:s.flat().filter(Boolean)}}var F=Object.freeze({unitsPerEm:2048,ascender:1950,descender:494});function h(e){if(typeof e!=="string")throw TypeError("Path must be a string. Received "+JSON.stringify(e))}function H(e,t){var n="",r=0,s=-1,i=0,a;for(var l=0;l<=e.length;++l){if(l<e.length)a=e.charCodeAt(l);else if(a===47)break;else a=47;if(a===47){if(s===l-1||i===1);else if(s!==l-1&&i===2){if(n.length<2||r!==2||n.charCodeAt(n.length-1)!==46||n.charCodeAt(n.length-2)!==46){if(n.length>2){var u=n.lastIndexOf("/");if(u!==n.length-1){if(u===-1)n="",r=0;else n=n.slice(0,u),r=n.length-1-n.lastIndexOf("/");s=l,i=0;continue}}else if(n.length===2||n.length===1){n="",r=0,s=l,i=0;continue}}if(t){if(n.length>0)n+="/..";else n="..";r=2}}else{if(n.length>0)n+="/"+e.slice(s+1,l);else n=e.slice(s+1,l);r=l-s-1}s=l,i=0}else if(a===46&&i!==-1)++i;else i=-1}return n}function ie(e,t){var n=t.dir||t.root,r=t.base||(t.name||"")+(t.ext||"");if(!n)return r;if(n===t.root)return n+r;return n+e+r}function M(){var e="",t=!1,n;for(var r=arguments.length-1;r>=-1&&!t;r--){var s;if(r>=0)s=arguments[r];else{if(n===void 0)n=process.cwd();s=n}if(h(s),s.length===0)continue;e=s+"/"+e,t=s.charCodeAt(0)===47}if(e=H(e,!t),t)if(e.length>0)return"/"+e;else return"/";else if(e.length>0)return e;else return"."}function B(e){if(h(e),e.length===0)return".";var t=e.charCodeAt(0)===47,n=e.charCodeAt(e.length-1)===47;if(e=H(e,!t),e.length===0&&!t)e=".";if(e.length>0&&n)e+="/";if(t)return"/"+e;return e}function oe(e){return h(e),e.length>0&&e.charCodeAt(0)===47}function se(){if(arguments.length===0)return".";var e;for(var t=0;t<arguments.length;++t){var n=arguments[t];if(h(n),n.length>0)if(e===void 0)e=n;else e+="/"+n}if(e===void 0)return".";return B(e)}function ae(e,t){if(h(e),h(t),e===t)return"";if(e=M(e),t=M(t),e===t)return"";var n=1;for(;n<e.length;++n)if(e.charCodeAt(n)!==47)break;var r=e.length,s=r-n,i=1;for(;i<t.length;++i)if(t.charCodeAt(i)!==47)break;var a=t.length,l=a-i,u=s<l?s:l,d=-1,c=0;for(;c<=u;++c){if(c===u){if(l>u){if(t.charCodeAt(i+c)===47)return t.slice(i+c+1);else if(c===0)return t.slice(i+c)}else if(s>u){if(e.charCodeAt(n+c)===47)d=c;else if(c===0)d=0}break}var I=e.charCodeAt(n+c),Z=t.charCodeAt(i+c);if(I!==Z)break;else if(I===47)d=c}var b="";for(c=n+d+1;c<=r;++c)if(c===r||e.charCodeAt(c)===47)if(b.length===0)b+="..";else b+="/..";if(b.length>0)return b+t.slice(i+d);else{if(i+=d,t.charCodeAt(i)===47)++i;return t.slice(i)}}function le(e){return e}function ce(e){if(h(e),e.length===0)return".";var t=e.charCodeAt(0),n=t===47,r=-1,s=!0;for(var i=e.length-1;i>=1;--i)if(t=e.charCodeAt(i),t===47){if(!s){r=i;break}}else s=!1;if(r===-1)return n?"/":".";if(n&&r===1)return"//";return e.slice(0,r)}function ue(e,t){if(t!==void 0&&typeof t!=="string")throw TypeError('"ext" argument must be a string');h(e);var n=0,r=-1,s=!0,i;if(t!==void 0&&t.length>0&&t.length<=e.length){if(t.length===e.length&&t===e)return"";var a=t.length-1,l=-1;for(i=e.length-1;i>=0;--i){var u=e.charCodeAt(i);if(u===47){if(!s){n=i+1;break}}else{if(l===-1)s=!1,l=i+1;if(a>=0)if(u===t.charCodeAt(a)){if(--a===-1)r=i}else a=-1,r=l}}if(n===r)r=l;else if(r===-1)r=e.length;return e.slice(n,r)}else{for(i=e.length-1;i>=0;--i)if(e.charCodeAt(i)===47){if(!s){n=i+1;break}}else if(r===-1)s=!1,r=i+1;if(r===-1)return"";return e.slice(n,r)}}function de(e){h(e);var t=-1,n=0,r=-1,s=!0,i=0;for(var a=e.length-1;a>=0;--a){var l=e.charCodeAt(a);if(l===47){if(!s){n=a+1;break}continue}if(r===-1)s=!1,r=a+1;if(l===46){if(t===-1)t=a;else if(i!==1)i=1}else if(t!==-1)i=-1}if(t===-1||r===-1||i===0||i===1&&t===r-1&&t===n+1)return"";return e.slice(t,r)}function he(e){if(e===null||typeof e!=="object")throw TypeError('The "pathObject" argument must be of type Object. Received type '+typeof e);return ie("/",e)}function fe(e){h(e);var t={root:"",dir:"",base:"",ext:"",name:""};if(e.length===0)return t;var n=e.charCodeAt(0),r=n===47,s;if(r)t.root="/",s=1;else s=0;var i=-1,a=0,l=-1,u=!0,d=e.length-1,c=0;for(;d>=s;--d){if(n=e.charCodeAt(d),n===47){if(!u){a=d+1;break}continue}if(l===-1)u=!1,l=d+1;if(n===46){if(i===-1)i=d;else if(c!==1)c=1}else if(i!==-1)c=-1}if(i===-1||l===-1||c===0||c===1&&i===l-1&&i===a+1){if(l!==-1)if(a===0&&r)t.base=t.name=e.slice(1,l);else t.base=t.name=e.slice(a,l)}else{if(a===0&&r)t.name=e.slice(1,i),t.base=e.slice(1,l);else t.name=e.slice(a,i),t.base=e.slice(a,l);t.ext=e.slice(i,l)}if(a>0)t.dir=e.slice(0,a-1);else if(r)t.dir="/";return t}var me="/",ge=":",pe=((e)=>(e.posix=e,e))({resolve:M,normalize:B,isAbsolute:oe,join:se,relative:ae,_makeLong:le,dirname:ce,basename:ue,extname:de,format:he,parse:fe,sep:me,delimiter:ge,win32:null,posix:null}),P=pe;function ye(e){if(!e.startsWith("file://"))return e;let t=decodeURIComponent(e.slice(7));if(/^\/[A-Za-z]:\//.test(t))return t.slice(1);return t}var Oe=P.dirname(ye(""));var Ye=Object.freeze({hinting:"slight",edging:"subpixel-antialias",subpixel:!0,linearMetrics:!0});var Je=new Float64Array(1),Qe=new Float64Array(1),g=null,x=null,p=null,O=null,V=null;function z(){return typeof globalThis<"u"&&typeof globalThis.Bun<"u"&&typeof globalThis.window>"u"}function v(e){if(!z())return null;try{let t=__require;if(t)return t(e)}catch{}return null}function G(){if(!z())return!1;if(!g)g=v("bun:ffi");if(!x)x=v("node:fs");if(!p)p=v("node:path");return Boolean(g&&x&&p)}function xe(){if(!G()||!g||!p)return null;let e=typeof process<"u"?process:void 0;if(e?.env?.OPENPEACH_NATIVE_LIB)return p.resolve(e.env.OPENPEACH_NATIVE_LIB);let t=g.suffix,n=e?.platform==="win32"?`openpeach_engine.${t}`:`libopenpeach_engine.${t}`,r=".";if(!r)return null;return p.resolve(r,"../../../native/engine/build",n)}function Se(){if(!G()||!g||!x)return;let e=xe();if(!e||!x.existsSync(e))return;let{dlopen:t,FFIType:n}=g;try{O=t(e,{op_step_spring:{args:[n.f64,n.f64,n.f64,n.f64,n.f64,n.f64,n.f64,n.f64,n.ptr,n.ptr],returns:n.i32},op_fnv1a_hash:{args:[n.ptr,n.u64],returns:n.u32},op_rgba_diff_count:{args:[n.ptr,n.ptr,n.u64,n.u8,n.ptr],returns:n.u64},op_engine_version:{args:[],returns:n.cstring}}).symbols,V=e}catch{O=null,V=null}}Se();var Ze=`
#import <CoreText/CoreText.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreFoundation/CoreFoundation.h>
#import <AppKit/AppKit.h>
#include <stdint.h>
#include <string.h>
#include <math.h>

static const double OP_IOS_SF_UNITS_PER_EM = ${F.unitsPerEm};
static const double OP_IOS_SF_ASCENDER = ${F.ascender};
static const double OP_IOS_SF_DESCENDER = ${F.descender};

static NSMutableDictionary<NSString *, id> *opCustomCGFonts(void) {
    static NSMutableDictionary<NSString *, id> *dict = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        dict = [[NSMutableDictionary alloc] init];
    });
    return dict;
}

static NSString *opNormalizeFamilyKey(const char *familyName, int familyLen) {
    if (!familyName || familyLen <= 0) return nil;
    NSString *raw = [[NSString alloc] initWithBytes:familyName length:(NSUInteger)familyLen encoding:NSUTF8StringEncoding];
    if (!raw) return nil;
    NSString *trimmed = [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
    return trimmed.length > 0 ? trimmed : nil;
}

static int opHasValidSfntHeader(const uint8_t *bytes, int len) {
    if (!bytes || len < 12) return 0;
    uint32_t tag = ((uint32_t)bytes[0] << 24) | ((uint32_t)bytes[1] << 16) | ((uint32_t)bytes[2] << 8) | (uint32_t)bytes[3];
    if (tag != 0x00010000u && tag != 0x4F54544Fu && tag != 0x74727565u && tag != 0x74746366u && tag != 0x74797031u) {
        return 0;
    }
    if (tag != 0x74746366u) {
        uint16_t numTables = (uint16_t)(((uint16_t)bytes[4] << 8) | (uint16_t)bytes[5]);
        if (numTables == 0 || len < 12 + (int)numTables * 16) {
            return 0;
        }
    }
    return 1;
}

int op_register_coretext_font(
    const char *familyName,
    int familyLen,
    const uint8_t *fontBytes,
    int fontLen
) {
    @autoreleasepool {
        NSString *key = opNormalizeFamilyKey(familyName, familyLen);
        if (!key || !opHasValidSfntHeader(fontBytes, fontLen)) {
            return -1;
        }
        CFDataRef cfData = CFDataCreate(kCFAllocatorDefault, fontBytes, (CFIndex)fontLen);
        if (!cfData) return -2;
        CGDataProviderRef provider = CGDataProviderCreateWithCFData(cfData);
        CFRelease(cfData);
        if (!provider) return -3;
        CGFontRef cgFont = CGFontCreateWithDataProvider(provider);
        CGDataProviderRelease(provider);
        if (!cgFont) return -4;

        // Validate that CoreText can instantiate a CTFontRef from the CGFontRef.
        CTFontRef probeFont = CTFontCreateWithGraphicsFont(cgFont, 16.0, NULL, NULL);
        if (!probeFont) {
            CGFontRelease(cgFont);
            return -5;
        }
        CFRelease(probeFont);

        NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
        @synchronized(dict) {
            dict[key] = CFBridgingRelease(cgFont);
        }
        return 0;
    }
}

int op_has_coretext_font(const char *familyName, int familyLen) {
    @autoreleasepool {
        NSString *key = opNormalizeFamilyKey(familyName, familyLen);
        if (!key) return 0;
        NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
        @synchronized(dict) {
            return dict[key] != nil ? 1 : 0;
        }
    }
}

void op_clear_coretext_fonts(void) {
    @autoreleasepool {
        NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
        @synchronized(dict) {
            [dict removeAllObjects];
        }
    }
}

static CTFontRef opCreateCustomCTFont(NSString *familyKey, double fontSize, int fontWeight) {
    if (!familyKey) return NULL;
    CGFontRef cgFont = NULL;
    NSMutableDictionary<NSString *, id> *dict = opCustomCGFonts();
    @synchronized(dict) {
        id entry = dict[familyKey];
        if (entry) {
            cgFont = (__bridge CGFontRef)entry;
            CGFontRetain(cgFont);
        }
    }
    if (!cgFont) return NULL;
    CTFontRef baseFont = CTFontCreateWithGraphicsFont(cgFont, (CGFloat)fontSize, NULL, NULL);
    CGFontRelease(cgFont);
    if (!baseFont) return NULL;

    // If this is a variable font with a 'wght' axis, apply the requested numeric weight.
    CFArrayRef axes = CTFontCopyVariationAxes(baseFont);
    if (axes) {
        BOOL hasWeightAxis = NO;
        CFIndex count = CFArrayGetCount(axes);
        for (CFIndex i = 0; i < count; i++) {
            CFDictionaryRef axisDict = (CFDictionaryRef)CFArrayGetValueAtIndex(axes, i);
            CFNumberRef axisId = (CFNumberRef)CFDictionaryGetValue(axisDict, kCTFontVariationAxisIdentifierKey);
            int32_t tag = 0;
            if (axisId && CFNumberGetValue(axisId, kCFNumberSInt32Type, &tag) && tag == 0x77676874) {
                hasWeightAxis = YES;
                break;
            }
        }
        CFRelease(axes);
        if (hasWeightAxis && fontWeight >= 100 && fontWeight <= 900) {
            int32_t wghtTag = 0x77676874;
            double wghtVal = (double)fontWeight;
            CFNumberRef keyNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt32Type, &wghtTag);
            CFNumberRef valNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberDoubleType, &wghtVal);
            if (keyNum && valNum) {
                const void *vKeys[] = { keyNum };
                const void *vVals[] = { valNum };
                CFDictionaryRef varDict = CFDictionaryCreate(
                    kCFAllocatorDefault, vKeys, vVals, 1,
                    &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks
                );
                if (varDict) {
                    const void *aKeys[] = { kCTFontVariationAttribute };
                    const void *aVals[] = { varDict };
                    CFDictionaryRef attrDict = CFDictionaryCreate(
                        kCFAllocatorDefault, aKeys, aVals, 1,
                        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks
                    );
                    if (attrDict) {
                        CTFontDescriptorRef varDesc = CTFontDescriptorCreateWithAttributes(attrDict);
                        if (varDesc) {
                            CTFontRef varied = CTFontCreateCopyWithAttributes(baseFont, (CGFloat)fontSize, NULL, varDesc);
                            if (varied) {
                                CFRelease(baseFont);
                                baseFont = varied;
                            }
                            CFRelease(varDesc);
                        }
                        CFRelease(attrDict);
                    }
                    CFRelease(varDict);
                }
            }
            if (keyNum) CFRelease(keyNum);
            if (valNum) CFRelease(valNum);
        }
    }
    return baseFont;
}

static NSFontWeight opMapFontWeight(int w) {
    if (w <= 150) return NSFontWeightUltraLight;
    if (w <= 250) return NSFontWeightThin;
    if (w <= 350) return NSFontWeightLight;
    if (w <= 450) return NSFontWeightRegular;
    if (w <= 550) return NSFontWeightMedium;
    if (w <= 650) return NSFontWeightSemibold;
    if (w <= 750) return NSFontWeightBold;
    if (w <= 850) return NSFontWeightHeavy;
    return NSFontWeightBlack;
}

int op_rasterize_coretext(
    const char *utf8Text,
    int textLen,
    double widthPt,
    double heightPt,
    double scale,
    double fontSize,
    int fontWeight,
    double r, double g, double b, double a,
    int textAlign,
    double lineHeight,
    double letterSpacing,
    int useCustomTracking,
    int maxLines,
    int isMonospace,
    int isRounded,
    const char *customFontFamily,
    int customFontFamilyLen,
    const int *spanTriples,
    int spanCount,
    int *outUsedCustomFont,
    uint8_t *outRgba,
    int outBufBytes
) {
    @autoreleasepool {
        if (outUsedCustomFont) *outUsedCustomFont = 0;
        int pxW = (int)ceil(widthPt * scale);
        int pxH = (int)ceil(heightPt * scale);
        if (pxW <= 0 || pxH <= 0 || outBufBytes < pxW * pxH * 4) return -1;
        memset(outRgba, 0, (size_t)pxW * (size_t)pxH * 4);

        NSString *str = [[NSString alloc] initWithBytes:utf8Text length:(NSUInteger)textLen encoding:NSUTF8StringEncoding];
        if (!str) return -2;

        NSString *customKey = opNormalizeFamilyKey(customFontFamily, customFontFamilyLen);
        CTFontRef customCtFont = customKey ? opCreateCustomCTFont(customKey, fontSize, fontWeight) : NULL;
        BOOL usedCustom = (customCtFont != NULL);
        if (outUsedCustomFont) *outUsedCustomFont = usedCustom ? 1 : 0;

        NSFont *sysFont = nil;
        if (!usedCustom) {
            NSFontWeight nsWeight = opMapFontWeight(fontWeight);
            if (isMonospace) {
                sysFont = [NSFont monospacedSystemFontOfSize:(CGFloat)fontSize weight:nsWeight];
            } else {
                sysFont = [NSFont systemFontOfSize:(CGFloat)fontSize weight:nsWeight];
                if (isRounded && sysFont) {
                    NSFontDescriptor *desc = [sysFont.fontDescriptor fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded];
                    if (desc) {
                        NSFont *rounded = [NSFont fontWithDescriptor:desc size:(CGFloat)fontSize];
                        if (rounded) sysFont = rounded;
                    }
                }
            }
            if (!sysFont) return -3;
        }

        CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGFloat comps[4] = { (CGFloat)r, (CGFloat)g, (CGFloat)b, (CGFloat)a };
        CGColorRef cgColor = CGColorCreate(cs, comps);

        id primaryFontObj = usedCustom ? (__bridge id)customCtFont : (id)sysFont;
        NSMutableDictionary *attrs = [NSMutableDictionary dictionaryWithObjectsAndKeys:
            primaryFontObj, (id)kCTFontAttributeName,
            (__bridge id)cgColor, (id)kCTForegroundColorAttributeName,
            nil];
        if (useCustomTracking) {
            attrs[NSKernAttributeName] = @(letterSpacing);
        }

        NSMutableAttributedString *attrStr = [[NSMutableAttributedString alloc] initWithString:str attributes:attrs];
        if (spanTriples && spanCount > 0) {
            NSUInteger strLen = [str length];
            for (int si = 0; si < spanCount; si++) {
                int sStart = spanTriples[si * 3];
                int sLen = spanTriples[si * 3 + 1];
                int sWeight = spanTriples[si * 3 + 2];
                if (sStart < 0 || sLen <= 0 || (NSUInteger)(sStart + sLen) > strLen) continue;
                if (sWeight == fontWeight) continue;
                if (usedCustom) {
                    CTFontRef spanCustom = opCreateCustomCTFont(customKey, fontSize, sWeight);
                    if (spanCustom) {
                        [attrStr addAttribute:(id)kCTFontAttributeName value:(__bridge id)spanCustom range:NSMakeRange((NSUInteger)sStart, (NSUInteger)sLen)];
                        CFRelease(spanCustom);
                    }
                } else {
                    NSFontWeight spanNsWeight = opMapFontWeight(sWeight);
                    NSFont *spanFont = nil;
                    if (isMonospace) {
                        spanFont = [NSFont monospacedSystemFontOfSize:(CGFloat)fontSize weight:spanNsWeight];
                    } else {
                        spanFont = [NSFont systemFontOfSize:(CGFloat)fontSize weight:spanNsWeight];
                        if (isRounded && spanFont) {
                            NSFontDescriptor *desc = [spanFont.fontDescriptor fontDescriptorWithDesign:NSFontDescriptorSystemDesignRounded];
                            if (desc) {
                                NSFont *rounded = [NSFont fontWithDescriptor:desc size:(CGFloat)fontSize];
                                if (rounded) spanFont = rounded;
                            }
                        }
                    }
                    if (spanFont) {
                        [attrStr addAttribute:(id)kCTFontAttributeName value:spanFont range:NSMakeRange((NSUInteger)sStart, (NSUInteger)sLen)];
                    }
                }
            }
        }
        CTFramesetterRef framesetter = CTFramesetterCreateWithAttributedString((__bridge CFAttributedStringRef)attrStr);
        // When maxLines == 1, avoid spurious wrapping from tiny Skia-vs-CoreText width differences.
        // Otherwise wrap at exactly the laid-out width, as TextKit does (lineFragmentPadding 0);
        // intrinsic widths already carry the measurer's ceil(width + 0.5) slack.
        double frameW = (maxLines == 1) ? (widthPt + 32.0) : widthPt;
        CGPathRef path = CGPathCreateWithRect(CGRectMake(0, 0, (CGFloat)frameW, (CGFloat)(heightPt + 2000.0)), NULL);
        CTFrameRef frame = CTFramesetterCreateFrame(framesetter, CFRangeMake(0, 0), path, NULL);

        CGContextRef ctx = CGBitmapContextCreate(
            outRgba, (size_t)pxW, (size_t)pxH, 8, (size_t)pxW * 4,
            cs, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big
        );
        if (ctx) {
            CGContextSetAllowsAntialiasing(ctx, true);
            CGContextSetShouldAntialias(ctx, true);
            CGContextSetAllowsFontSmoothing(ctx, false);
            CGContextSetShouldSmoothFonts(ctx, false);
            CGContextSetAllowsFontSubpixelPositioning(ctx, true);
            CGContextSetShouldSubpixelPositionFonts(ctx, true);
            CGContextSetAllowsFontSubpixelQuantization(ctx, true);
            CGContextSetShouldSubpixelQuantizeFonts(ctx, true);
            CGContextScaleCTM(ctx, (CGFloat)scale, (CGFloat)scale);

            CFArrayRef lines = CTFrameGetLines(frame);
            CFIndex lineCount = CFArrayGetCount(lines);
            CFIndex drawCount = (maxLines > 0 && lineCount > maxLines) ? maxLines : lineCount;

            double topY = (double)pxH / scale;
            double fontAscent = usedCustom ? (double)CTFontGetAscent(customCtFont) : (double)sysFont.ascender;
            double fontDescent = usedCustom ? (double)CTFontGetDescent(customCtFont) : (double)(-sysFont.descender);
            double fontLeading = usedCustom ? (double)CTFontGetLeading(customCtFont) : 0.0;
            double natLineH = usedCustom ? (fontAscent + fontDescent + fontLeading) : round(fontAscent + fontDescent);

            double metricAscent = usedCustom ? fontAscent : (fontSize * OP_IOS_SF_ASCENDER / OP_IOS_SF_UNITS_PER_EM);
            double metricDescent = usedCustom ? fontDescent : (fontSize * OP_IOS_SF_DESCENDER / OP_IOS_SF_UNITS_PER_EM);
            double metricLineH = usedCustom ? natLineH : (metricAscent + metricDescent);
            double step = (lineHeight > 0.0) ? lineHeight : natLineH;
            double lineHeightBaseline = (lineHeight >= metricLineH)
                ? (lineHeight + metricAscent - metricDescent) / 2.0
                : lineHeight - metricDescent;

            for (CFIndex i = 0; i < drawCount; i++) {
                CTLineRef line = (CTLineRef)CFArrayGetValueAtIndex(lines, i);
                CGFloat lAsc = 0, lDesc = 0, lLead = 0;
                double lineW = CTLineGetTypographicBounds(line, &lAsc, &lDesc, &lLead);
                double useAsc = lAsc > fontAscent ? (double)lAsc : fontAscent;
                double firstBaseline = (lineHeight > 0.0)
                    ? lineHeightBaseline
                    : ((!usedCustom && fontSize >= 17.0 && fontSize <= 33.0) ? (useAsc - 1.0 / scale) : useAsc);
                double baselineFromTop = firstBaseline + (double)i * step;
                double cgY = topY - baselineFromTop;
                double cgX = 0.0;
                if (textAlign == 1) cgX = fmax(0.0, (widthPt - lineW) / 2.0);
                else if (textAlign == 2) cgX = fmax(0.0, widthPt - lineW);

                CGContextSetTextPosition(ctx, (CGFloat)cgX, (CGFloat)cgY);
                CTLineDraw(line, ctx);
            }
            CGContextRelease(ctx);
        }

        if (customCtFont) CFRelease(customCtFont);
        CFRelease(frame);
        CGPathRelease(path);
        CFRelease(framesetter);
        CGColorRelease(cgColor);
        CGColorSpaceRelease(cs);
        return 0;
    }
}
`;var tt=new Intl.Segmenter("en",{granularity:"grapheme"});var _=["iphone-17-pro","ipad-pro-11","pixel-9","macos-desktop","windows-desktop"];var U={"iphone-17-pro":{scale:3,dynamicIsland:{source:"UIScreen._exclusionArea",rectPx:{left:415,top:42,width:375,height:110},drawnSizeSource:"SBUISystemApertureLayoutMetrics._inertSize",drawnSizePt:{width:125.33333333333333,height:36.666666666666664},cornerRadiusSource:"SBUISystemApertureLayoutMetrics.minimumContinuousCornerRadius",cornerRadiusPx:55,cornerCurve:"continuous"},homeIndicator:{source:"MTLumaDodgePillSettings+MTLumaDodgePillView",widthPt:144,heightPt:5,bottomPt:8,layerCornerRadiusPt:4,renderedRectPx:{left:387,top:2583,width:432,height:15},grayOnWhite:102,grayOnBlack:153}},"ipad-pro-11":{scale:2,dynamicIsland:null,homeIndicator:{source:"MTLumaDodgePillSettings+MTLumaDodgePillView",widthPt:273,heightPt:5.5,bottomPt:7.5,layerCornerRadiusPt:4,renderedRectPx:{left:561,top:2394,width:546,height:11},grayOnWhite:100,grayOnBlack:155}}};var T=U["iphone-17-pro"],w=U["ipad-pro-11"];function K(e){if(e.dynamicIsland===null)return{kind:"none",left:0,width:0,height:0,top:0,borderRadius:0};let t=e.dynamicIsland.rectPx,n=e.dynamicIsland.drawnSizePt;return{kind:"dynamic-island",left:t.left/e.scale,width:n.width,height:n.height,top:t.top/e.scale,borderRadius:e.dynamicIsland.cornerRadiusPx/e.scale}}function W(e){let t=e.homeIndicator;return{kind:"ios-home-indicator",width:t.widthPt,height:t.heightPt,bottom:t.bottomPt,borderRadius:Math.min(t.layerCornerRadiusPt,t.heightPt/2),onLightContent:Ce(t.grayOnWhite),onDarkContent:Fe(t.grayOnBlack)}}function Ce(e){return{color:"#000000",opacity:(255-e)/255}}function Fe(e){return{color:"#FFFFFF",opacity:e/255}}var Y=411.42857142857144,ke=923.4285714285714,R=65.9047619047619,o={"iphone-17-pro":{id:"iphone-17-pro",name:"iPhone 17 Pro",shortLabel:"iPhone 17 Pro (402×874 @3x)",os:"ios",osVersion:"27.2",formFactor:"phone",brand:"Apple",manufacturer:"Apple",modelName:"iPhone 17 Pro",width:402,height:874,scale:T.scale,physicalWidth:1206,physicalHeight:2622,fps:120,cornerRadius:62,statusBarHeight:54,homeIndicatorHeight:34,safeArea:{top:62,bottom:34,left:0,right:0},safeAreaLandscape:{top:0,bottom:20,left:62,right:62},cutout:K(T),homeIndicator:W(T),splitView:{supported:!1,defaultMode:"single",sidebarWidth:0,detailWidth:402}},"ipad-pro-11":{id:"ipad-pro-11",name:'iPad Pro 11"',shortLabel:'iPad Pro 11" (834×1210 @2x)',os:"ipados",osVersion:"27.2",formFactor:"tablet",brand:"Apple",manufacturer:"Apple",modelName:"iPad Pro 11-inch (M5)",width:834,height:1210,scale:w.scale,physicalWidth:1668,physicalHeight:2420,fps:120,cornerRadius:30,statusBarHeight:32,homeIndicatorHeight:20,safeArea:{top:32,bottom:20,left:0,right:0},safeAreaLandscape:{top:32,bottom:20,left:0,right:0},cutout:K(w),homeIndicator:W(w),splitView:{supported:!0,defaultMode:"split",sidebarWidth:320,detailWidth:514}},"pixel-9":{id:"pixel-9",name:"Android Pixel 9",shortLabel:"Android Pixel 9 (1080×2424 px @2.625x)",os:"android",osVersion:"15",formFactor:"phone",brand:"google",manufacturer:"Google",modelName:"Pixel 9",width:Y,height:ke,scale:2.625,physicalWidth:1080,physicalHeight:2424,fps:60,cornerRadius:50.285714285714285,statusBarHeight:R,homeIndicatorHeight:24,safeArea:{top:R,bottom:24,left:0,right:0},safeAreaLandscape:{top:24,bottom:24,left:R,right:0},cutout:{kind:"punch-hole",left:189.52380952380952,width:32,height:32,top:16.952380952380953,borderRadius:16},homeIndicator:{kind:"android-gesture-bar",width:108,height:4,bottom:10,borderRadius:2,onLightContent:{color:"#000000",opacity:0.6},onDarkContent:{color:"#ffffff",opacity:0.9215686274509803}},splitView:{supported:!1,defaultMode:"single",sidebarWidth:0,detailWidth:Y}},"macos-desktop":{id:"macos-desktop",name:"macOS Desktop",shortLabel:"macOS Desktop (1280×800 @2x)",os:"macos",osVersion:"15",formFactor:"desktop",brand:"Apple",manufacturer:"Apple",modelName:"MacBook Pro",width:1280,height:800,scale:2,physicalWidth:2560,physicalHeight:1600,fps:60,cornerRadius:10,statusBarHeight:28,homeIndicatorHeight:0,safeArea:{top:28,bottom:0,left:0,right:0},safeAreaLandscape:{top:28,bottom:0,left:0,right:0},cutout:{kind:"none",left:0,width:0,height:0,top:0,borderRadius:0},homeIndicator:{kind:"none",width:0,height:0,bottom:0,borderRadius:0},splitView:{supported:!1,defaultMode:"single",sidebarWidth:0,detailWidth:1280}},"windows-desktop":{id:"windows-desktop",name:"Windows Desktop",shortLabel:"Windows Desktop (1280×720 @1x)",os:"windows",osVersion:"11",formFactor:"desktop",brand:"Microsoft",manufacturer:"Microsoft",modelName:"Windows Desktop",width:1280,height:720,scale:1,physicalWidth:1280,physicalHeight:720,fps:60,cornerRadius:8,statusBarHeight:32,homeIndicatorHeight:0,safeArea:{top:32,bottom:0,left:0,right:0},safeAreaLandscape:{top:32,bottom:0,left:0,right:0},cutout:{kind:"none",left:0,width:0,height:0,top:0,borderRadius:0},homeIndicator:{kind:"none",width:0,height:0,bottom:0,borderRadius:0},splitView:{supported:!1,defaultMode:"single",sidebarWidth:0,detailWidth:1280}}},f={"iphone-se-3":{name:"iPhone SE (3rd generation)",width:375,height:667,scale:2,physicalWidth:750,physicalHeight:1334,cornerRadius:0,statusBarHeight:20,homeIndicatorHeight:0,safeArea:{top:20,bottom:0,left:0,right:0},safeAreaLandscape:{top:0,bottom:0,left:0,right:0}},"ipad-air-11":{name:'iPad Air 11"',width:820,height:1180,scale:2,physicalWidth:1640,physicalHeight:2360,cornerRadius:18,statusBarHeight:32,homeIndicatorHeight:20,safeArea:{top:32,bottom:20,left:0,right:0},safeAreaLandscape:{top:32,bottom:20,left:0,right:0}}};class j extends Error{requestedId;validPresetIds;constructor(e){super(`Unknown device preset "${e}". Valid presets: ${_.join(", ")}`);this.name="UnknownDevicePresetError",this.requestedId=e,this.validPresetIds=_}}function X(e){return typeof e==="string"&&_.includes(e)}function E(e){if(e===void 0)return o["iphone-17-pro"];if(typeof e==="object"&&e!==null&&X(e.id))return o[e.id];let t=typeof e==="string"?e.trim():String(e);if(X(t))return o[t];throw new j(t)}var ot=Object.freeze({colorScheme:"light",dynamicTypeScale:1}),Me=Object.freeze({systemBackground:"#FFFFFF",secondarySystemBackground:"#F2F2F7",tertiarySystemBackground:"#FFFFFF",systemGroupedBackground:"#F2F2F7",secondarySystemGroupedBackground:"#FFFFFF",tertiarySystemGroupedBackground:"#F2F2F7",label:"#000000",secondaryLabel:"#3C3C43",tertiaryLabel:"#8E8E93",placeholderText:"#8E8E93",separator:"#C6C6C8",opaqueSeparator:"#C6C6C8",systemFill:"#E5E5EA",secondarySystemFill:"#E9E9EB",systemBlue:"#007AFF",systemGreen:"#34C759",systemRed:"#FF3B30",systemOrange:"#FF9500",systemYellow:"#FFCC00",systemGray:"#8E8E93",systemGray2:"#AEAEB2",systemGray3:"#C7C7CC",systemGray4:"#D1D1D6",systemGray5:"#E5E5EA",systemGray6:"#F2F2F7",tabBarBackground:"rgba(249, 249, 251, 0.96)",alertBackground:"#F9F9FB",chromeControlBackground:"#FFFFFF",chromeControlBorder:"rgba(0, 0, 0, 0.06)",homeIndicator:"#000000"}),Pe=Object.freeze({systemBackground:"#000000",secondarySystemBackground:"#1C1C1E",tertiarySystemBackground:"#2C2C2E",systemGroupedBackground:"#000000",secondarySystemGroupedBackground:"#1C1C1E",tertiarySystemGroupedBackground:"#2C2C2E",label:"#FFFFFF",secondaryLabel:"#AEAEB2",tertiaryLabel:"#8E8E93",placeholderText:"#8E8E93",separator:"#38383A",opaqueSeparator:"#38383A",systemFill:"#3A3A3C",secondarySystemFill:"#39393D",systemBlue:"#0A84FF",systemGreen:"#30D158",systemRed:"#FF453A",systemOrange:"#FF9F0A",systemYellow:"#FFD60A",systemGray:"#8E8E93",systemGray2:"#636366",systemGray3:"#48484A",systemGray4:"#3A3A3C",systemGray5:"#2C2C2E",systemGray6:"#1C1C1E",tabBarBackground:"rgba(28, 28, 30, 0.96)",alertBackground:"#2C2C2E",chromeControlBackground:"#2C2C2E",chromeControlBorder:"rgba(255, 255, 255, 0.14)",homeIndicator:"#FFFFFF"}),st=Object.freeze({light:Me,dark:Pe});var Te=new Float64Array(1),pt=new Uint32Array(Te.buffer);function q(e,t){let n=Number.isFinite(e)&&e>0?e:393,r=Number.isFinite(t)&&t>0?t:852,i=n>r?216:336;return Math.min(i,Math.floor(r*0.55))}function k(e,t,n){let r=Number.isFinite(e)&&e>0?e:393,s=Number.isFinite(t)&&t>0?t:852;if(!n)return{x:0,y:s,width:r,height:0};let i=q(r,s);return{x:0,y:Math.max(0,s-i),width:r,height:i}}class J{_state={visible:!1,height:0,frame:{x:0,y:852,width:393,height:0},shifted:!1,mode:"letters"};_listeners=new Set;_dismissHandler=null;getState(){return{...this._state,frame:{...this._state.frame}}}isVisible(){return this._state.visible}getMetrics(){if(!this._state.visible)return;return{screenX:this._state.frame.x,screenY:this._state.frame.y,width:this._state.frame.width,height:this._state.frame.height}}setDismissHandler(e){this._dismissHandler=e}notifyShow(e,t,n){if(n!==void 0)this._dismissHandler=n;let r=this._state.visible?{...this._state.frame}:k(e,t,!1),s=k(e,t,!0),i=this._state.visible;this._state={...this._state,visible:!0,height:s.height,frame:s};let a={startCoordinates:{screenX:r.x,screenY:r.y,width:r.width,height:r.height},endCoordinates:{screenX:s.x,screenY:s.y,width:s.width,height:s.height},duration:250,easing:"keyboard"};if(!i||r.height!==s.height)this._emit("keyboardWillShow",a),this._emit("keyboardDidShow",a);return a}notifyHide(e,t){let n={...this._state.frame},r=k(e,t,!1),s=this._state.visible;this._state={...this._state,visible:!1,height:0,frame:r,shifted:!1};let i={startCoordinates:{screenX:n.x,screenY:n.y,width:n.width,height:n.height},endCoordinates:{screenX:r.x,screenY:r.y,width:r.width,height:r.height},duration:250,easing:"keyboard"};if(s)this._emit("keyboardWillHide",i),this._emit("keyboardDidHide",i);return i}dismiss(){if(this._dismissHandler)this._dismissHandler();else if(this._state.visible)this.notifyHide(this._state.frame.width||393,this._state.frame.y+this._state.frame.height||852)}subscribe(e){return this._listeners.add(e),()=>{this._listeners.delete(e)}}reset(){this._state={visible:!1,height:0,frame:{x:0,y:852,width:393,height:0},shifted:!1,mode:"letters"},this._dismissHandler=null}_emit(e,t){let n=this.getState();for(let r of Array.from(this._listeners))r(e,t,n)}}var we=new J;var zt={"iphone-17-pro":{id:o["iphone-17-pro"].id,name:o["iphone-17-pro"].name,os:o["iphone-17-pro"].os,formFactor:o["iphone-17-pro"].formFactor,width:o["iphone-17-pro"].width,height:o["iphone-17-pro"].height,scale:o["iphone-17-pro"].scale,physicalWidth:o["iphone-17-pro"].physicalWidth,physicalHeight:o["iphone-17-pro"].physicalHeight,fps:o["iphone-17-pro"].fps,statusBarHeight:o["iphone-17-pro"].statusBarHeight,homeIndicatorHeight:o["iphone-17-pro"].homeIndicatorHeight,safeArea:{...o["iphone-17-pro"].safeArea}},"ipad-pro-11":{id:o["ipad-pro-11"].id,name:o["ipad-pro-11"].name,os:o["ipad-pro-11"].os,formFactor:o["ipad-pro-11"].formFactor,width:o["ipad-pro-11"].width,height:o["ipad-pro-11"].height,scale:o["ipad-pro-11"].scale,physicalWidth:o["ipad-pro-11"].physicalWidth,physicalHeight:o["ipad-pro-11"].physicalHeight,fps:o["ipad-pro-11"].fps,statusBarHeight:o["ipad-pro-11"].statusBarHeight,homeIndicatorHeight:o["ipad-pro-11"].homeIndicatorHeight,safeArea:{...o["ipad-pro-11"].safeArea}},"pixel-9":{id:o["pixel-9"].id,name:o["pixel-9"].name,os:o["pixel-9"].os,formFactor:o["pixel-9"].formFactor,width:o["pixel-9"].width,height:o["pixel-9"].height,scale:o["pixel-9"].scale,physicalWidth:o["pixel-9"].physicalWidth,physicalHeight:o["pixel-9"].physicalHeight,fps:o["pixel-9"].fps,statusBarHeight:o["pixel-9"].statusBarHeight,homeIndicatorHeight:o["pixel-9"].homeIndicatorHeight,safeArea:{...o["pixel-9"].safeArea}},"macos-desktop":{id:o["macos-desktop"].id,name:o["macos-desktop"].name,os:o["macos-desktop"].os,formFactor:o["macos-desktop"].formFactor,width:o["macos-desktop"].width,height:o["macos-desktop"].height,scale:o["macos-desktop"].scale,physicalWidth:o["macos-desktop"].physicalWidth,physicalHeight:o["macos-desktop"].physicalHeight,fps:o["macos-desktop"].fps,statusBarHeight:o["macos-desktop"].statusBarHeight,homeIndicatorHeight:o["macos-desktop"].homeIndicatorHeight,safeArea:{...o["macos-desktop"].safeArea}},"windows-desktop":{id:o["windows-desktop"].id,name:o["windows-desktop"].name,os:o["windows-desktop"].os,formFactor:o["windows-desktop"].formFactor,width:o["windows-desktop"].width,height:o["windows-desktop"].height,scale:o["windows-desktop"].scale,physicalWidth:o["windows-desktop"].physicalWidth,physicalHeight:o["windows-desktop"].physicalHeight,fps:o["windows-desktop"].fps,statusBarHeight:o["windows-desktop"].statusBarHeight,homeIndicatorHeight:o["windows-desktop"].homeIndicatorHeight,safeArea:{...o["windows-desktop"].safeArea}},"iphone-se":{id:"iphone-se",name:"iPhone SE",os:"ios",formFactor:"phone",width:f["iphone-se-3"].width,height:f["iphone-se-3"].height,scale:f["iphone-se-3"].scale,physicalWidth:f["iphone-se-3"].physicalWidth,physicalHeight:f["iphone-se-3"].physicalHeight,fps:60,statusBarHeight:f["iphone-se-3"].statusBarHeight,homeIndicatorHeight:f["iphone-se-3"].homeIndicatorHeight,safeArea:{...f["iphone-se-3"].safeArea}}};function Q(e){let t=E(e);return{width:t.width,height:t.height,scale:t.scale,safeArea:{...t.safeArea}}}var Re=new Float64Array(1),Gt=new Uint32Array(Re.buffer);function _e(){let e={count:0,draft:"",tasks:["Verify UIKit layout metrics","Check spring physics & hit-testing","Stream CPU scene diffs over WS","Validate Liquid Glass backdrop pass","Run .oprec Go-Live Resume replay"],completedTasks:{},scrollOffset:0,cardExpanded:!1,glassIntensity:1};function t(){let r=e.draft.trim();if(r)e.tasks=[r,...e.tasks],e.draft=""}function n(r=Q()){return y({testID:"app-root",style:{width:r.width,height:r.height,backgroundColor:"#E9EEF8",paddingTop:r.safeArea.top,paddingHorizontal:18,gap:14}},S({testID:"nav-bar",glass:{blurRadius:22,tintColor:"rgba(255, 255, 255, 0.56)",borderHighlight:"rgba(255, 255, 255, 0.85)",saturation:1.8,specularOpacity:0.45},style:{height:54,borderRadius:20,paddingHorizontal:16,backgroundColor:"rgba(255, 255, 255, 0.56)",borderColor:"rgba(255, 255, 255, 0.78)",borderWidth:1,alignItems:"center",gap:10}},m("OpenPeach",{testID:"nav-title",style:{fontSize:22,fontWeight:"700",color:"#111827",flex:1}}),y({testID:"status-pill",spring:{stiffness:320,damping:22},style:{width:96,height:28,borderRadius:14,backgroundColor:e.count>0?"#007AFF":"#E2E8F0",alignItems:"center",paddingTop:5,scale:e.cardExpanded?1.06:1}},m(e.count>0?`LIVE #${e.count}`:"IDLE",{testID:"status-pill-text",style:{fontSize:12,fontWeight:"700",color:e.count>0?"#FFFFFF":"#475569"}}))),y({testID:"counter-card",spring:{stiffness:280,damping:22},glass:{blurRadius:26,tintColor:"rgba(255, 255, 255, 0.64)",borderHighlight:"rgba(255, 255, 255, 0.92)",saturation:1.9,specularOpacity:0.55},style:{backgroundColor:"rgba(255, 255, 255, 0.68)",borderColor:"rgba(255, 255, 255, 0.85)",borderWidth:1.5,borderRadius:24,padding:18,gap:12,translateY:e.cardExpanded?6:0,scale:e.cardExpanded?1.02:1}},m("iOS 27 Liquid Glass Surface",{testID:"card-subtitle",style:{fontSize:12,fontWeight:"600",color:"#64748B"}}),m(`Count: ${e.count}`,{testID:"counter-value",style:{fontSize:34,fontWeight:"700",color:"#0F172A"}}),S({style:{gap:10}},C({testID:"btn-inc",title:"+1 Increment",style:{flex:1,backgroundColor:"#007AFF",borderRadius:14},onPress:()=>{e.count+=1,e.cardExpanded=!e.cardExpanded}}),C({testID:"btn-reset",title:"Reset",style:{width:92,backgroundColor:"rgba(226, 232, 240, 0.9)",borderRadius:14},textStyle:{color:"#1E293B"},onPress:()=>{e.count=0,e.cardExpanded=!1}}))),S({testID:"task-input-row",style:{gap:8}},L({testID:"task-input",value:e.draft,placeholder:"Add QA checklist item...",style:{flex:1,backgroundColor:"rgba(255, 255, 255, 0.86)",borderColor:"rgba(148, 163, 184, 0.45)",borderRadius:14},onChangeText:(s)=>{e.draft=s},onSubmitEditing:()=>{t()}}),C({testID:"btn-add-task",title:"Add",style:{width:74,backgroundColor:"#34C759",borderRadius:14},onPress:()=>{t()}})),m(`Checklist (${e.tasks.length})`,{testID:"checklist-header",style:{fontSize:13,fontWeight:"600",color:"#475569"}}),N({testID:"task-list",scrollOffset:e.scrollOffset,onScroll:(s)=>{e.scrollOffset=Math.max(0,Math.min(360,e.scrollOffset+s))},style:{flex:1,gap:10,paddingBottom:24}},...e.tasks.map((s,i)=>{let a=Boolean(e.completedTasks[s]);return y({testID:`task-item-${i}`,spring:i===0?{stiffness:300,damping:24}:void 0,glass:{blurRadius:14,tintColor:a?"rgba(220, 252, 231, 0.78)":"rgba(255, 255, 255, 0.72)",borderHighlight:a?"rgba(52, 199, 89, 0.7)":"rgba(255, 255, 255, 0.85)"},style:{backgroundColor:a?"rgba(220, 252, 231, 0.82)":"rgba(255, 255, 255, 0.78)",borderColor:a?"rgba(52, 199, 89, 0.75)":"rgba(255, 255, 255, 0.85)",borderWidth:a?1.5:1,borderRadius:16,padding:14},onPress:()=>{e.completedTasks[s]=!e.completedTasks[s]}},m(s,{testID:`task-text-${i}`,style:{fontSize:15,fontWeight:"500",color:a?"#15803D":"#1E293B"}}))})))}return{state:e,render:n}}function Ee(e){return e.assertText("counter-value","Count: 0"),e.tap("btn-inc"),e.advanceFrames(6),e.assertText("counter-value","Count: 1"),e.tap("btn-inc"),e.advanceFrames(6),e.assertText("counter-value","Count: 2"),e.typeText("task-input","Ship OpenPeach v0.2"),e.tap("btn-add-task"),e.advanceFrames(4),e.assertText("task-text-0","Ship OpenPeach v0.2"),e.scroll("task-list",48),e.advanceFrames(3),e.tap("btn-reset"),e.advanceFrames(6),e.assertText("counter-value","Count: 0"),e.trace}globalThis.__OPENPEACH_STATIC_APP_MODULE__=A;})();
