import { ui } from '@/constants/designSystem';
import React, { useState, useEffect } from 'react';
import { View, Text, TouchableOpacity, ScrollView, Alert, Platform, Modal, TextInput } from 'react-native';
import { X, Save, AlertTriangle, UserCircle } from 'lucide-react-native';
import { SsfButton } from './SsfButton';
import { getScoringRulesForItem, formatCriteriaForUI, ScoringEntryMode } from '../../core/utils/scoringRules';

interface Props {
  visible: boolean;
  onClose: () => void;
  onSave: (totalMark: number, maxMark: number) => void;
  participantName: string;
  codeLetter: string;
  tenantId: string;
  itemNameEn: string;
  itemNameMl: string;
  itemType: string;
  judgeIndex: number;
  initialTotal?: number;
}

export function DirectMarkEntryModal({
  visible,
  onClose,
  onSave,
  participantName,
  codeLetter,
  tenantId,
  itemNameEn,
  itemNameMl,
  itemType,
  judgeIndex,
  initialTotal,
}: Props) {
  
  const [loading, setLoading] = useState(true);
  const [eventCriteria, setEventCriteria] = useState<any[]>([]);
  const [entryMode, setEntryMode] = useState<ScoringEntryMode>('criteria');
  const [eventTotalMarks, setEventTotalMarks] = useState(NaN);
  const [ruleError, setRuleError] = useState('');
  
  const [scores, setScores] = useState<Record<string, number>>({});
  
  useEffect(() => {
    if (visible) {
      loadCriteria();
      if (initialTotal !== undefined) {
        setScores({ total: initialTotal });
      } else {
        setScores({});
      }
    }
  }, [visible, initialTotal]);

  const loadCriteria = async () => {
    setLoading(true);
    setEventTotalMarks(NaN); setRuleError('');
    try {
      const rules = await getScoringRulesForItem(itemNameEn, itemNameMl, itemType as any, tenantId);
      setEventCriteria(formatCriteriaForUI(rules.criteria));
      setEntryMode(rules.entry_mode);
      setEventTotalMarks(rules.total_marks);
    } catch (e: any) {
      setRuleError(e.message || 'Unable to load scoring configuration.');
    } finally {
      setLoading(false);
    }
  };

  const updateScore = (key: string, val: number, max: number) => {
    if (val > max) {
      if (Platform.OS === 'web') window.alert(`Maximum mark is ${max}`);
      return;
    }
    setScores(prev => ({ ...prev, [key]: val }));
  };

  const handleScoreChange = (key: string, text: string, max: number) => {
    const numericText = text.replace(/[^0-9]/g, '');
    if (numericText === '') {
      setScores(prev => {
        const { [key]: _removed, ...rest } = prev;
        return rest;
      });
      return;
    }
    updateScore(key, Number(numericText), max);
  };

  const getTotal = () => {
    return entryMode === 'total_only'
      ? Number(scores.total ?? 0)
      : Object.values(scores).reduce((a, b) => a + b, 0);
  };

  const handleSubmit = () => {
    if (!Number.isFinite(eventTotalMarks) || eventTotalMarks <= 0) {
      Alert.alert('Scoring configuration required', 'Configure maximum marks for this competition first.'); return;
    }
    if (entryMode === 'criteria' && eventCriteria.length === 0) {
      Alert.alert('Scoring configuration required', 'No scoring criteria are configured for this competition.'); return;
    }
    const missingKeys = entryMode === 'total_only'
      ? (scores.total === undefined ? ['total'] : [])
      : eventCriteria.filter(criterion => scores[criterion.key] === undefined).map(criterion => criterion.key);
    const save = () => {
      const completedScores = entryMode === 'total_only'
        ? { ...scores, total: scores.total ?? 0 }
        : eventCriteria.reduce((next, criterion) => ({ ...next, [criterion.key]: scores[criterion.key] ?? 0 }), scores);
      const total = entryMode === 'total_only'
        ? Number(completedScores.total)
        : Object.values(completedScores as Record<string, number>).reduce((sum, value) => sum + Number(value), 0);
      onSave(total, eventTotalMarks);
      onClose();
    };

    if (missingKeys.length === 0) {
      save();
      return;
    }

    const missingLabels = entryMode === 'total_only'
      ? ['Total mark']
      : eventCriteria.filter(criterion => missingKeys.includes(criterion.key)).map(criterion => criterion.label || criterion.key);
    const description = `Blank ${missingLabels.join(', ')} field(s) for Judge ${judgeIndex} will be saved as 0 for Code ${codeLetter}.`;
    if (Platform.OS === 'web') {
      if (window.confirm(`${description}\n\nContinue?`)) save();
      return;
    }
    Alert.alert('Blank marks will be 0', description, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Save as 0', onPress: save },
    ]);
  };

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View className="flex-1 bg-black/50 justify-end sm:justify-center p-4">
        <View className="bg-white rounded-t-3xl sm:rounded-2xl w-full max-w-lg mx-auto overflow-hidden flex-shrink-1">
          <View className="flex-row items-center justify-between p-4 border-b border-ui-border bg-blue-50">
            <View>
              <View className="flex-row items-center gap-2">
                <UserCircle size={16} color="#2563EB" />
                <Text className="font-poppins-bold text-blue-700 uppercase text-[10px] tracking-wider">
                  Direct Entry - Judge {judgeIndex}
                </Text>
              </View>
              <Text className="font-poppins-bold text-base text-ui-text mt-1">{participantName}</Text>
              <Text className="font-poppins text-xs text-ui-text-muted">Code: {codeLetter}</Text>
            </View>
            <TouchableOpacity onPress={onClose} className="w-8 h-8 rounded-full bg-blue-100 items-center justify-center">
              <X size={20} color="#2563EB" />
            </TouchableOpacity>
          </View>
          
          {ruleError ? <Text className="p-3 text-red-700 font-poppins text-xs">{ruleError}</Text> : null}
          {loading ? (
            <View className="p-8 items-center"><Text>Loading rules...</Text></View>
          ) : (
            <ScrollView className="p-4" keyboardShouldPersistTaps="handled">
              
              {/* Mark Entry UI */}
              <View className="bg-slate-50 rounded-xl border border-slate-200 p-4 mb-4">
                {entryMode === 'total_only' ? (
                  <View className="flex-row items-center justify-between">
                    <Text className="font-poppins text-slate-700">Total Marks</Text>
                    <View className="flex-row items-center bg-white border border-slate-300 rounded-lg overflow-hidden">
                      <TextInput
                        keyboardType="numeric"
                        value={scores.total !== undefined ? scores.total.toString() : ''}
                        onChangeText={(val) => handleScoreChange('total', val, eventTotalMarks)}
                        style={{ width: 60, height: 40, textAlign: 'center', fontSize: 16, fontWeight: 'bold' }}
                      />
                      <View className="bg-slate-100 h-full px-2 justify-center border-l border-slate-200">
                        <Text className="font-poppins text-xs text-slate-500">/ {eventTotalMarks}</Text>
                      </View>
                    </View>
                  </View>
                ) : (
                  eventCriteria.map(c => (
                    <View key={c.key} className="mb-3 flex-row justify-between items-center border-b border-slate-200 pb-3 last:border-b-0 last:pb-0 last:mb-0">
                      <View className="flex-1 pr-4">
                        <Text className="font-poppins text-slate-700 text-sm">{c.label}</Text>
                        <Text className="font-poppins text-slate-400 text-[10px]">Max {c.max} marks</Text>
                      </View>
                      <View className="flex-row items-center bg-white border border-slate-300 rounded-lg overflow-hidden">
                        <TextInput
                          keyboardType="numeric"
                          value={scores[c.key] !== undefined ? scores[c.key].toString() : ''}
                          onChangeText={(val) => handleScoreChange(c.key, val, c.max)}
                          style={{ width: 50, height: 36, textAlign: 'center', fontSize: 14, fontWeight: 'bold' }}
                        />
                      </View>
                    </View>
                  ))
                )}
                
                {entryMode === 'criteria' && (
                  <View className="mt-4 pt-3 border-t border-slate-200 flex-row justify-between items-center">
                    <Text className="font-poppins-bold text-slate-700 text-sm">Total Calculated</Text>
                    <Text className="font-poppins-black text-lg text-slate-800">{getTotal()} <Text className="text-xs text-slate-500 font-poppins">/ {eventTotalMarks}</Text></Text>
                  </View>
                )}
              </View>

              <SsfButton 
                label="Save Marks" 
                onPress={handleSubmit} 
                className="w-full bg-blue-600"
              />
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );
}
