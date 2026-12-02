// Everything Raju says, in Hinglish.
// Each reply has `text` (Roman script, shown on screen) and `speech`
// (Devanagari, read aloud by a hi-IN text-to-speech voice).
// Task texts and names are inserted as given (they may be in either script).

const q = (s) => `"${s}"`;
const ORDINALS_TEXT = ['1)', '2)', '3)', '4)', '5)', '6)', '7)', '8)', '9)'];
const ORDINALS_SPEECH = ['पहला', 'दूसरा', 'तीसरा', 'चौथा', 'पाँचवाँ', 'छठा', 'सातवाँ', 'आठवाँ', 'नौवाँ'];
const MAX_SPOKEN_ITEMS = 5;

function joinList(items, andWord) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} ${andWord} ${items[items.length - 1]}`;
}

function numbered(items, render) {
  const shown = items.slice(0, ORDINALS_TEXT.length);
  return {
    text: shown.map((it, i) => `${ORDINALS_TEXT[i]} ${render(it).text}`).join('  '),
    speech: shown
      .slice(0, MAX_SPOKEN_ITEMS)
      .map((it, i) => `${ORDINALS_SPEECH[i]}: ${render(it).speech}`)
      .join('। '),
  };
}

export const replies = {
  greeting: (name) => ({
    text: `Namaste ${name}! Main Raju hoon. Boliye, kisko kya kaam yaad dilana hai?`,
    speech: `नमस्ते ${name}! मैं राजू हूँ। बोलिए, किसको क्या काम याद दिलाना है?`,
  }),
  help: () => ({
    text:
      'Aap aise bol sakte hain: "Rahul ko bolo kal shaam 5 baje tak project complete kare", ' +
      '"Mujhe yaad dilana ki parso bill bharna hai", "Mere kaam batao", ya "Project wala kaam ho gaya".',
    speech:
      'आप ऐसे बोल सकते हैं: राहुल को बोलो कल शाम पाँच बजे तक प्रोजेक्ट कंप्लीट करे। ' +
      'मुझे याद दिलाना कि परसों बिल भरना है। मेरे काम बताओ। या, प्रोजेक्ट वाला काम हो गया।',
  }),
  thanks: () => ({ text: 'Koi baat nahi! Main hoon na.', speech: 'कोई बात नहीं! मैं हूँ ना।' }),
  unknown: () => ({
    text: 'Maaf kijiye, main samajh nahi paaya. Aise boliye: "Rahul ko bolo kal tak project complete kare".',
    speech: 'माफ़ कीजिए, मैं समझ नहीं पाया। ऐसे बोलिए: राहुल को बोलो कल तक प्रोजेक्ट कंप्लीट करे।',
  }),
  noFriends: () => ({
    text: 'Abhi Raju par aapka koi dost nahi juda hai. Upar "Dost" button dabakar apna invite link dost ko bhejiye.',
    speech: 'अभी राजू पर आपका कोई दोस्त नहीं जुड़ा है। ऊपर दोस्त वाला बटन दबाकर अपना इनवाइट लिंक दोस्त को भेजिए।',
  }),
  friendNotFound: (spoken, friendNames) => ({
    text: `${q(spoken)} naam ka koi dost nahi mila. Aapke dost hain: ${friendNames.join(', ')}.`,
    speech: `${spoken} नाम का कोई दोस्त नहीं मिला। आपके दोस्त हैं: ${joinList(friendNames, 'और')}।`,
  }),
  askWhichFriend: (names) => {
    const list = numbered(names, (n) => ({ text: n, speech: n }));
    return {
      text: `Kaunsa dost? ${list.text} — number ya naam boliye.`,
      speech: `कौन सा दोस्त? ${list.speech}। नंबर या नाम बोलिए।`,
    };
  },
  askFriend: () => ({ text: 'Kisko bolna hai?', speech: 'किसको बोलना है?' }),
  askTask: (friend) => ({ text: `${friend} ko kya karna hai?`, speech: `${friend} को क्या करना है?` }),
  askTaskSelf: () => ({ text: 'Kis baat ki yaad dilaun?', speech: 'किस बात की याद दिलाऊँ?' }),
  askDue: () => ({
    text: 'Kab tak karna hai? Jaise "kal shaam 5 baje tak" ya "2 ghante mein".',
    speech: 'कब तक करना है? जैसे, कल शाम पाँच बजे तक, या दो घंटे में।',
  }),
  dueUnclear: () => ({
    text: 'Time samajh nahi aaya. Aise boliye: "kal shaam 5 baje tak" ya "2 ghante mein".',
    speech: 'टाइम समझ नहीं आया। ऐसे बोलिए: कल शाम पाँच बजे तक, या दो घंटे में।',
  }),
  dueInPast: () => ({
    text: 'Yeh time to nikal chuka hai. Kab tak karna hai?',
    speech: 'यह टाइम तो निकल चुका है। कब तक करना है?',
  }),
  confirmAssign: (friend, task, when) => ({
    text: `${friend} ko bolun: ${q(task.text)} — ${when.text} tak? Haan ya na?`,
    speech: `${friend} को बोलूँ: ${task.speech}, ${when.speech} तक? हाँ या ना?`,
  }),
  confirmAgain: () => ({ text: 'Bhej doon? "Haan" ya "na" boliye.', speech: 'भेज दूँ? हाँ या ना बोलिए।' }),
  cancelled: () => ({ text: 'Theek hai, nahi bheja.', speech: 'ठीक है, नहीं भेजा।' }),
  dropped: () => ({ text: 'Theek hai, rehne diya.', speech: 'ठीक है, रहने दिया।' }),
  gaveUp: () => ({
    text: 'Maaf kijiye, samajh nahi aaya. Ek baar phir poori baat boliye.',
    speech: 'माफ़ कीजिए, समझ नहीं आया। एक बार फिर पूरी बात बोलिए।',
  }),
  pickNumber: () => ({ text: 'Number boliye, jaise "pehla" ya "2".', speech: 'नंबर बोलिए, जैसे पहला या दो।' }),
  assigned: (friend, reminderTimes) => {
    const head = { text: `Ho gaya! Maine ${friend} ko bata diya.`, speech: `हो गया! मैंने ${friend} को बता दिया।` };
    return withReminders(head, reminderTimes, { text: 'unhe', speech: 'उन्हें' });
  },
  selfAssigned: (task, when, reminderTimes) => {
    const head = {
      text: `Theek hai! ${q(task.text)} — ${when.text} tak.`,
      speech: `ठीक है! ${task.speech}, ${when.speech} तक।`,
    };
    return withReminders(head, reminderTimes, { text: 'aapko', speech: 'आपको' });
  },
  myTasksNone: () => ({
    text: 'Aapka koi kaam baaki nahi hai. Aaram kijiye!',
    speech: 'आपका कोई काम बाकी नहीं है। आराम कीजिए!',
  }),
  myTasks: (items) => {
    // items: [{ fromLabel|null, task:{text,speech}, when:{text,speech} }]
    const list = numbered(items, (it) => ({
      text: `${it.fromLabel ? `${it.fromLabel}: ` : ''}${it.task.text} — ${it.when.text} tak`,
      speech: `${it.fromLabel ? `${it.fromLabel} ने कहा, ` : ''}${it.task.speech}, ${it.when.speech} तक`,
    }));
    const one = items.length === 1;
    return {
      text: `${one ? 'Aapka 1 kaam baaki hai' : `Aapke ${items.length} kaam baaki hain`}. ${list.text}`,
      speech: `${one ? 'आपका एक काम बाकी है' : `आपके ${items.length} काम बाकी हैं`}। ${list.speech}।`,
    };
  },
  assignedNone: () => ({ text: 'Aapne abhi koi kaam nahi diya hai.', speech: 'आपने अभी कोई काम नहीं दिया है।' }),
  assignedList: (items) => {
    // items: [{ toLabel, task:{text,speech}, done:boolean, when:{text,speech} }]
    const list = numbered(items, (it) => ({
      text: `${it.toLabel}: ${it.task.text} — ${it.done ? 'ho gaya ✓' : `baaki hai (${it.when.text} tak)`}`,
      speech: `${it.toLabel}: ${it.task.speech}, ${it.done ? 'हो गया' : `बाकी है, ${it.when.speech} तक`}`,
    }));
    return { text: `Aapke diye kaam: ${list.text}`, speech: `आपके दिए काम। ${list.speech}।` };
  },
  completeWhich: (tasks) => {
    const list = numbered(tasks, (t) => t);
    return {
      text: `Kaunsa kaam ho gaya? ${list.text} — number boliye.`,
      speech: `कौन सा काम हो गया? ${list.speech}। नंबर बोलिए।`,
    };
  },
  completed: (task, fromLabel) =>
    fromLabel
      ? {
          text: `Shabaash! ${q(task.text)} ho gaya. Maine ${fromLabel} ko bata diya.`,
          speech: `शाबाश! ${task.speech}, हो गया। मैंने ${fromLabel} को बता दिया।`,
        }
      : { text: `Shabaash! ${q(task.text)} ho gaya.`, speech: `शाबाश! ${task.speech}, हो गया।` },
  friendsList: (names) => ({
    text: `Aapke dost: ${names.join(', ')}.`,
    speech: `आपके दोस्त: ${joinList(names, 'और')}।`,
  }),
  tooManyRequests: () => ({
    text: 'Thoda ruk kar phir boliye.',
    speech: 'थोड़ा रुक कर फिर बोलिए।',
  }),
};

function withReminders(head, reminderTimes, whom) {
  if (reminderTimes.length >= 2) {
    const [a, b] = reminderTimes;
    return {
      text: `${head.text} Main ${whom.text} 2 baar yaad dilaunga: ${a.text} aur ${b.text}.`,
      speech: `${head.speech} मैं ${whom.speech} दो बार याद दिलाऊँगा: ${a.speech} और ${b.speech}।`,
    };
  }
  if (reminderTimes.length === 1) {
    const [a] = reminderTimes;
    return {
      text: `${head.text} Deadline paas hai, isliye ${whom.text} ek baar yaad dilaunga: ${a.text}.`,
      speech: `${head.speech} डेडलाइन पास है, इसलिए ${whom.speech} एक बार याद दिलाऊँगा: ${a.speech}।`,
    };
  }
  return {
    text: `${head.text} Deadline bahut paas hai, isliye alag se yaad nahi dilaunga.`,
    speech: `${head.speech} डेडलाइन बहुत पास है, इसलिए अलग से याद नहीं दिलाऊँगा।`,
  };
}

// ---------------------------------------------------------------------------
// Inbox messages (what Raju tells a user later, e.g. via a notification).
// Rendered when read, so "kal"/"aaj" stay correct.

export function renderMessage(kind, data, when) {
  const task = { text: data.taskText, speech: data.taskSpeech || data.taskText };
  switch (kind) {
    case 'task_assigned':
      return {
        title: `${data.fromName} ne kaam diya`,
        text: `${data.fromName} ne aapko kaam diya hai: ${q(task.text)} — ${when.text} tak.`,
        speech: `${data.fromName} ने आपको काम दिया है: ${task.speech}, ${when.speech} तक।`,
      };
    case 'reminder':
      if (data.last) {
        return {
          title: 'Aakhri yaad',
          text: `Aakhri yaad: ${q(task.text)} ki deadline ${when.text} hai. Ho jaye to "ho gaya" boliye.`,
          speech: `आख़िरी याद: ${task.speech}, इसकी डेडलाइन ${when.speech} है। हो जाए तो, हो गया, बोलिए।`,
        };
      }
      return data.self
        ? {
            title: 'Yaad dila raha hoon',
            text: `Yaad dila raha hoon: ${q(task.text)} — ${when.text} tak.`,
            speech: `याद दिला रहा हूँ: ${task.speech}, ${when.speech} तक।`,
          }
        : {
            title: 'Yaad dila raha hoon',
            text: `Yaad dila raha hoon: ${data.fromName} ka kaam ${q(task.text)} — ${when.text} tak karna hai.`,
            speech: `याद दिला रहा हूँ: ${data.fromName} का काम, ${task.speech}, ${when.speech} तक करना है।`,
          };
    case 'task_done':
      return {
        title: `${data.toName} ne kaam kar diya`,
        text: `${data.toName} ne ${q(task.text)} kar diya! ✓`,
        speech: `${data.toName} ने ${task.speech}, कर दिया!`,
      };
    case 'task_cancelled':
      return {
        title: 'Kaam cancel hua',
        text: `${data.fromName} ne ${q(task.text)} wala kaam cancel kar diya.`,
        speech: `${data.fromName} ने ${task.speech}, वाला काम कैंसल कर दिया।`,
      };
    case 'friend_joined':
      return {
        title: 'Naya dost',
        text: `${data.name} aapse Raju par jud gaye! Ab aap unhe kaam bhej sakte hain.`,
        speech: `${data.name} आपसे राजू पर जुड़ गए! अब आप उन्हें काम भेज सकते हैं।`,
      };
    default:
      return { title: 'Raju', text: data.text ?? '', speech: data.speech ?? data.text ?? '' };
  }
}
