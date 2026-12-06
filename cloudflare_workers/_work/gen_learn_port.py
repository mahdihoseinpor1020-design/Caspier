import re,sys
src=open(sys.argv[1]).read()
lines=src.split('\n')
def code(l): return re.sub(r'\s+//.*$','',l)
def bal(l):
    c=code(l); c=re.sub(r"'(?:\\.|[^'\\])*'","''",c)
    return c.count('(')+c.count('[')+c.count('{')-c.count(')')-c.count(']')-c.count('}')
def grab_const(name):
    for i,l in enumerate(lines):
        if re.match(r'const '+re.escape(name)+r'\b',l):
            buf=[l]; depth=bal(l); j=i
            while depth>0 or not code(buf[-1]).rstrip().endswith(';'):
                j+=1; buf.append(lines[j]); depth+=bal(lines[j])
            return '\n'.join(buf)
    raise Exception(name)
def grab_fn(name):
    for i,l in enumerate(lines):
        if re.match(r'function '+re.escape(name)+r'\(',l):
            buf=[l]; j=i
            while lines[j]!='}':
                j+=1; buf.append(lines[j])
            return '\n'.join(buf)
    raise Exception(name)
fns={'learnSubjectScope','learnStatsOf','learnAbilityOf','learnState','learnElo','learnStatsAdd','learnSchedule','learnDiagnose','learnApply','learnInsightLine','learnHomeView','learnRankTopics','learnScoreExam','learnBrief','learnPublicQ'}
order=['LEARN_SUBJECTS','LEARN_DEFAULT_SUBJECT','LEARN_TOPICS','LEARN_TOPIC_BY_ID','LEARN_TOPIC_BY_TITLE','LEARN_LETTERS','LEARN_KINDS','LEARN_DIFFS','learnSubjectScope','learnTopicsOf','learnFa','LEARN_CONF','LEARN_BOX_MS','LEARN_KIND_FA','learnObj','learnNum','learnTehran','learnDayIso','learnDayKey','LEARN_ELO_DIFF','learnStatsOf','learnAbilityOf','learnState','learnElo','learnStatsAdd','learnSchedule','learnDiagnose','learnAcc','learnWeak','learnRecurring','learnApply','learnInsightLine','learnHomeView','learnRankTopics','learnTargetDiff','learnPublicQ','learnLetterIndex','learnScoreExam','learnBrief']
out=["// ============================================================================",
"// Learning core port — VERBATIM copies of the pure functions in",
"// platform/caspier-server/worker/parts/57-learn.mjs, so the bot and the platform build the",
"// SAME learner state (learn_state), attempts and exam results. Do not edit by hand:",
"// _work/learn_sync.test.mjs fails when these drift from the platform file.",
"// ============================================================================",""]
for n in order: out.append(grab_fn(n) if n in fns else grab_const(n))
open(sys.argv[2],'w').write('\n'.join(out)+'\n')
