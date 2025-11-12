import { App, TFile, Notice, WorkspaceLeaf, MarkdownView } from 'obsidian';
import AzureDevOpsPlugin from './main';
import { WorkItem, Iteration } from './main';

export interface KanbanBoard {
    file: TFile;
    content: string;
    lanes: KanbanLane[];
    metadata: KanbanMetadata;
}

export interface KanbanLane {
    title: string;
    items: KanbanItem[];
}

export interface KanbanItem {
    id: string;
    content: string;
    metadata: KanbanItemMetadata;
}

export interface KanbanItemMetadata {
    azureId?: number;
    azureState?: string;
    azureType?: string;
    assignedTo?: string;
    estimate?: number;
    tags?: string;
}

export interface KanbanMetadata {
    title: string;
    isAzureBoard: boolean;
    azureIteration?: string;
    lastSync?: number;
}

export class KanbanIntegration {
    private plugin: AzureDevOpsPlugin;
    private app: App;
    private isProcessing: boolean = false;

    constructor(plugin: AzureDevOpsPlugin) {
        this.plugin = plugin;
        this.app = plugin.app;
    }

    // ========== ОСНОВНЫЕ МЕТОДЫ СИНХРОНИЗАЦИИ ==========

    async syncAllKanbanBoards(): Promise<void> {
        if (this.isProcessing) {
            new Notice('🔄 Синхронизация уже выполняется...');
            return;
        }

        this.isProcessing = true;
        
        try {
            const kanbanFiles = this.getKanbanFiles();
            let syncedCount = 0;

            for (const file of kanbanFiles) {
                const success = await this.syncKanbanBoard(file);
                if (success) syncedCount++;
            }

            new Notice(`✅ Синхронизировано ${syncedCount} из ${kanbanFiles.length} досок`);
        } catch (error) {
            console.error('Kanban sync error:', error);
            new Notice(`❌ Ошибка синхронизации: ${error.message}`);
        } finally {
            this.isProcessing = false;
        }
    }

    async syncKanbanBoard(file: TFile): Promise<boolean> {
        try {
            const board = await this.parseKanbanBoard(file);
            if (!board.metadata.isAzureBoard) {
                return false;
            }

            const iteration = await this.getIterationForBoard(board);
            if (!iteration) {
                new Notice(`❌ Не найдена итерация для доски: ${board.metadata.title}`);
                return false;
            }

            const workItems = await this.plugin.getWorkItemsForIteration(iteration.id);
            await this.updateKanbanBoard(board, workItems);

            new Notice(`✅ Обновлена доска: ${board.metadata.title}`);
            return true;

        } catch (error) {
            console.error(`Error syncing board ${file.path}:`, error);
            return false;
        }
    }

    async createKanbanBoardFromIteration(iteration: Iteration, workItems: WorkItem[]): Promise<TFile> {
        const boardContent = this.generateKanbanContent(iteration, workItems);
        const fileName = `Azure DevOps - ${this.sanitizeFileName(iteration.name)}.kanban`;
        
        const file = await this.app.vault.create(fileName, boardContent);
        await this.app.workspace.getLeaf(true).openFile(file);
        
        return file;
    }

    // ========== ПАРСИНГ KANBAN ДОСОК ==========

    async parseKanbanBoard(file: TFile): Promise<KanbanBoard> {
        const content = await this.app.vault.read(file);
        const lines = content.split('\n');
        
        const metadata = this.extractKanbanMetadata(lines, file);
        const lanes = this.extractKanbanLanes(lines);
        
        return {
            file,
            content,
            lanes,
            metadata
        };
    }

    private extractKanbanMetadata(lines: string[], file: TFile): KanbanMetadata {
        const metadata: KanbanMetadata = {
            title: file.basename,
            isAzureBoard: false
        };

        // Проверяем frontmatter
        let inFrontmatter = false;
        for (const line of lines) {
            if (line.trim() === '---') {
                if (inFrontmatter) break;
                inFrontmatter = true;
                continue;
            }

            if (inFrontmatter) {
                if (line.startsWith('azure-iteration:')) {
                    metadata.azureIteration = line.split(':')[1]?.trim();
                    metadata.isAzureBoard = true;
                }
                if (line.startsWith('azure-sync:')) {
                    metadata.isAzureBoard = line.split(':')[1]?.trim() === 'true';
                }
            }

            // Проверяем заголовок
            if (line.startsWith('# ') && !metadata.title) {
                metadata.title = line.substring(2).trim();
            }
        }

        // Авто-определение Azure досок по содержанию
        if (!metadata.isAzureBoard) {
            const content = lines.join('\n');
            metadata.isAzureBoard = content.includes('Azure ID:') || 
                                  content.includes('azure-devops://') ||
                                  file.basename.toLowerCase().includes('azure');
        }

        return metadata;
    }

    private extractKanbanLanes(lines: string[]): KanbanLane[] {
        const lanes: KanbanLane[] = [];
        let currentLane: KanbanLane | null = null;

        for (const line of lines) {
            // Начало новой колонки
            if (line.startsWith('## ')) {
                if (currentLane) {
                    lanes.push(currentLane);
                }
                currentLane = {
                    title: line.substring(3).trim(),
                    items: []
                };
                continue;
            }

            // Элемент в колонке
            if (currentLane && line.trim().startsWith('- [ ]')) {
                const item = this.parseKanbanItem(line);
                if (item) {
                    currentLane.items.push(item);
                }
            }
        }

        if (currentLane) {
            lanes.push(currentLane);
        }

        return lanes;
    }

    private parseKanbanItem(line: string): KanbanItem | null {
        const contentMatch = line.match(/- \[ \] \*\*(.*?)\*\*/);
        if (!contentMatch) return null;

        const item: KanbanItem = {
            id: this.generateItemId(),
            content: contentMatch[1],
            metadata: {}
        };

        // Извлекаем метаданные Azure DevOps
        const azureIdMatch = line.match(/Azure ID: (\d+)/);
        if (azureIdMatch) {
            item.metadata.azureId = parseInt(azureIdMatch[1]);
        }

        const stateMatch = line.match(/State: (.*?)(?:\n|$)/);
        if (stateMatch) {
            item.metadata.azureState = stateMatch[1];
        }

        const typeMatch = line.match(/Type: (.*?)(?:\n|$)/);
        if (typeMatch) {
            item.metadata.azureType = typeMatch[1];
        }

        const assigneeMatch = line.match(/Assignee: (.*?)(?:\n|$)/);
        if (assigneeMatch) {
            item.metadata.assignedTo = assigneeMatch[1];
        }

        const estimateMatch = line.match(/Estimate: (.*?) points/);
        if (estimateMatch) {
            item.metadata.estimate = parseFloat(estimateMatch[1]);
        }

        const tagsMatch = line.match(/Tags: (.*?)(?:\n|$)/);
        if (tagsMatch) {
            item.metadata.tags = tagsMatch[1];
        }

        return item;
    }

    // ========== ОБНОВЛЕНИЕ KANBAN ДОСОК ==========

    private async updateKanbanBoard(board: KanbanBoard, workItems: WorkItem[]): Promise<void> {
        const stateMapping = this.plugin['parseStateMapping']();
        const newLanes = this.createLanesFromWorkItems(workItems, stateMapping);
        
        const newContent = this.generateKanbanContentFromLanes(
            board.metadata,
            newLanes,
            workItems
        );

        await this.app.vault.modify(board.file, newContent);
        
        // Обновляем метаданные
        board.metadata.lastSync = Date.now();
    }

    private createLanesFromWorkItems(workItems: WorkItem[], stateMapping: Record<string, string>): KanbanLane[] {
        const lanesMap: Map<string, KanbanLane> = new Map();

        workItems.forEach(workItem => {
            const azureState = workItem.fields['System.State'];
            const laneTitle = stateMapping[azureState] || azureState;

            if (!lanesMap.has(laneTitle)) {
                lanesMap.set(laneTitle, {
                    title: laneTitle,
                    items: []
                });
            }

            const lane = lanesMap.get(laneTitle)!;
            const item = this.workItemToKanbanItem(workItem);
            lane.items.push(item);
        });

        // Сортируем колонки по логическому порядку
        const sortedLanes = Array.from(lanesMap.values()).sort((a, b) => {
            const order = ['To Do', 'In Progress', 'Done', 'Closed'];
            const aIndex = order.indexOf(a.title);
            const bIndex = order.indexOf(b.title);
            return (aIndex === -1 ? 999 : aIndex) - (bIndex === -1 ? 999 : bIndex);
        });

        return sortedLanes;
    }
    private enhanceKanbanIntegration() {
    // Перехватываем рендеринг Kanban для лучшей интеграции
    this.registerMarkdownPostProcessor((el, ctx) => {
        const isKanban = this.isKanbanBoard();
        if (!isKanban) return;
        
        // Находим все Azure задачи в Kanban
        const azureTasks = el.findAll('.azure-task-item');
        azureTasks.forEach(taskEl => {
            // Добавляем дополнительные классы для Kanban
            taskEl.addClass('kanban-azure-integrated');
            
            // Убеждаемся что стили применяются
            const type = taskEl.getAttr('data-workitem-type');
            if (type === 'User Story') {
                taskEl.addClass('user-story-highlight');
            }
        });
    });
}
    private workItemToKanbanItem(workItem: WorkItem): KanbanItem {
        const title = workItem.fields['System.Title'];
        const assignedTo = workItem.fields['System.AssignedTo']?.displayName;
        const workItemType = workItem.fields['System.WorkItemType'];
        const estimate = workItem.fields['Microsoft.VSTS.Scheduling.Effort'];
        const tags = workItem.fields['System.Tags'];
        const state = workItem.fields['System.State'];

        let content = `**${title}**\n`;
        content += `- Azure ID: ${workItem.id}\n`;
        content += `- Type: ${workItemType}\n`;
        
        if (assignedTo) {
            content += `- Assignee: ${assignedTo}\n`;
        }
        
        if (estimate) {
            content += `- Estimate: ${estimate} points\n`;
        }
        
        if (tags) {
            content += `- Tags: ${tags}\n`;
        }
        
        content += `- State: ${state}\n`;
        content += `- [Open in Azure](${this.plugin['settings'].endpoint}/${this.plugin['settings'].organization}/${this.plugin['settings'].project}/_workitems/edit/${workItem.id}/)\n`;

        return {
            id: workItem.id.toString(),
            content: content,
            metadata: {
                azureId: workItem.id,
                azureState: state,
                azureType: workItemType,
                assignedTo: assignedTo,
                estimate: estimate,
                tags: tags
            }
        };
    }

    // ========== ГЕНЕРАЦИЯ СОДЕРЖИМОГО ==========

    generateKanbanContent(iteration: Iteration, workItems: WorkItem[]): string {
        const stateMapping = this.plugin['parseStateMapping']();
        const lanes = this.createLanesFromWorkItems(workItems, stateMapping);
        
        const metadata: KanbanMetadata = {
            title: iteration.name,
            isAzureBoard: true,
            azureIteration: iteration.id,
            lastSync: Date.now()
        };

        return this.generateKanbanContentFromLanes(metadata, lanes, workItems);
    }

    private generateKanbanContentFromLanes(
        metadata: KanbanMetadata, 
        lanes: KanbanLane[], 
        workItems: WorkItem[]
    ): string {
        let content = '---\n';
        content += 'kanban-plugin: basic\n';
        
        if (metadata.isAzureBoard) {
            content += 'azure-sync: true\n';
            if (metadata.azureIteration) {
                content += `azure-iteration: ${metadata.azureIteration}\n`;
            }
        }
        
        content += '---\n\n';
        content += `# ${metadata.title}\n\n`;

        // Статистика
        const totalItems = workItems.length;
        const completedItems = workItems.filter(item => 
            ['Done', 'Closed', 'Resolved'].includes(item.fields['System.State'])
        ).length;
        
        if (totalItems > 0) {
            const progress = Math.round((completedItems / totalItems) * 100);
            content += `**Прогресс:** ${progress}% (${completedItems}/${totalItems} задач)\n\n`;
        }

        // Колонки
        lanes.forEach(lane => {
            content += `## ${lane.title}\n\n`;
            
            lane.items.forEach(item => {
                content += `- [ ] ${item.content}\n`;
            });
            
            content += '\n';
        });

        // Футер
        content += '---\n';
        content += `*Автоматически сгенерировано из Azure DevOps*\n`;
        content += `*Последнее обновление: ${new Date().toLocaleString()}*`;

        return content;
    }

    // ========== ОБРАБОТКА ИЗМЕНЕНИЙ В KANBAN ==========

    async handleKanbanChange(file: TFile, oldContent: string, newContent: string): Promise<void> {
        if (!this.plugin.settings.kanbanSync) return;

        try {
            const board = await this.parseKanbanBoard(file);
            if (!board.metadata.isAzureBoard) return;

            const changes = this.detectKanbanChanges(oldContent, newContent);
            await this.processKanbanChanges(changes, board);

        } catch (error) {
            console.error('Error handling kanban change:', error);
        }
    }

    private detectKanbanChanges(oldContent: string, newContent: string): KanbanChange[] {
        const changes: KanbanChange[] = [];
        const oldLines = oldContent.split('\n');
        const newLines = newContent.split('\n');

        // Простая реализация - в продакшене нужно более сложное сравнение
        for (let i = 0; i < Math.min(oldLines.length, newLines.length); i++) {
            if (oldLines[i] !== newLines[i]) {
                const azureIdMatch = newLines[i].match(/Azure ID: (\d+)/);
                if (azureIdMatch) {
                    changes.push({
                        type: 'item_moved',
                        azureId: parseInt(azureIdMatch[1]),
                        newLine: newLines[i],
                        oldLine: oldLines[i]
                    });
                }
            }
        }

        return changes;
    }

    private async processKanbanChanges(changes: KanbanChange[], board: KanbanBoard): Promise<void> {
        for (const change of changes) {
            if (change.type === 'item_moved' && change.azureId) {
                await this.syncItemStateChange(change.azureId, change.newLine, board);
            }
        }
    }

    private async syncItemStateChange(azureId: number, newLine: string, board: KanbanBoard): Promise<void> {
        try {
            // Определяем новую колонку из контекста
            const laneTitle = this.getLaneTitleFromContext(newLine, board.content);
            if (!laneTitle) return;

            const stateMapping = this.plugin['parseStateMapping']();
            const newState = this.mapLaneToAzureState(laneTitle, stateMapping);
            
            if (newState) {
                const success = await this.plugin.updateWorkItemState(azureId, newState);
                if (success) {
                    console.log(`Updated work item ${azureId} to state: ${newState}`);
                }
            }

        } catch (error) {
            console.error(`Error syncing state change for item ${azureId}:`, error);
        }
    }

    // ========== ВСПОМОГАТЕЛЬНЫЕ МЕТОДЫ ==========

    private getKanbanFiles(): TFile[] {
        return this.app.vault.getFiles().filter(file => 
            file.extension === 'kanban'
        );
    }

    private async getIterationForBoard(board: KanbanBoard): Promise<Iteration | null> {
        if (board.metadata.azureIteration) {
            if (board.metadata.azureIteration === 'current') {
                return await this.plugin.getCurrentIteration();
            } else {
                // Поиск по ID или имени
                const iterations = await this.plugin.getIterations('all');
                return iterations.find(it => 
                    it.id === board.metadata.azureIteration || 
                    it.name === board.metadata.azureIteration
                ) || null;
            }
        }
        return await this.plugin.getCurrentIteration();
    }

    private getLaneTitleFromContext(line: string, content: string): string | null {
        const lines = content.split('\n');
        const lineIndex = lines.indexOf(line);
        
        // Ищем заголовок колонки выше текущей строки
        for (let i = lineIndex; i >= 0; i--) {
            if (lines[i].startsWith('## ')) {
                return lines[i].substring(3).trim();
            }
        }
        
        return null;
    }

    private mapLaneToAzureState(laneTitle: string, stateMapping: Record<string, string>): string | null {
        // Обратный маппинг: Kanban -> Azure DevOps
        for (const [azureState, kanbanState] of Object.entries(stateMapping)) {
            if (kanbanState === laneTitle) {
                return azureState;
            }
        }
        
        // Если не найдено в маппинге, возвращаем как есть
        return laneTitle;
    }

    private sanitizeFileName(name: string): string {
        return name.replace(/[<>:"/\\|?*]/g, '-');
    }

    private generateItemId(): string {
        return Math.random().toString(36).substring(2, 9);
    }

    // ========== API ДЛЯ ОСНОВНОГО ПЛАГИНА ==========

    async initialize(): Promise<void> {
        // Регистрируем обработчики событий
        this.registerEventHandlers();
    }

    private registerEventHandlers(): void {
        // Обработчик изменений файлов
        this.plugin.registerEvent(
            this.app.vault.on('modify', (file) => {
                if (file instanceof TFile && file.extension === 'kanban') {
                    // Здесь можно добавить обработку изменений в реальном времени
                }
            })
        );

        // Обработчик переименования файлов
        this.plugin.registerEvent(
            this.app.vault.on('rename', (file, oldPath) => {
                if (file instanceof TFile && file.extension === 'kanban') {
                    console.log(`Kanban board renamed: ${oldPath} -> ${file.path}`);
                }
            })
        );
    }

    // ========== УТИЛИТЫ ДЛЯ UI ==========

    getBoardStats(board: KanbanBoard): KanbanStats {
        const totalItems = board.lanes.reduce((sum, lane) => sum + lane.items.length, 0);
        const completedItems = board.lanes
            .filter(lane => ['Done', 'Closed'].includes(lane.title))
            .reduce((sum, lane) => sum + lane.items.length, 0);

        return {
            totalItems,
            completedItems,
            progress: totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0,
            lastSync: board.metadata.lastSync
        };
    }

    async getAzureConnectedBoards(): Promise<KanbanBoard[]> {
        const kanbanFiles = this.getKanbanFiles();
        const azureBoards: KanbanBoard[] = [];

        for (const file of kanbanFiles) {
            const board = await this.parseKanbanBoard(file);
            if (board.metadata.isAzureBoard) {
                azureBoards.push(board);
            }
        }

        return azureBoards;
    }
}

// ========== ТИПЫ ==========

interface KanbanChange {
    type: 'item_moved' | 'item_created' | 'item_deleted';
    azureId?: number;
    newLine: string;
    oldLine?: string;
}

interface KanbanStats {
    totalItems: number;
    completedItems: number;
    progress: number;
    lastSync?: number;
}

// ========== ДЕКОРАТОРЫ ДЛЯ ОСНОВНОГО ПЛАГИНА ==========

// Добавляем методы в основной класс плагина
declare module './main' {
    interface AzureDevOpsPlugin {
        kanbanIntegration: KanbanIntegration;
        initializeKanbanIntegration(): void;
    }
}

// Патчим основной класс для добавления Kanban интеграции
export function initializeKanbanIntegration(plugin: AzureDevOpsPlugin): void {
    plugin.kanbanIntegration = new KanbanIntegration(plugin);
    
    plugin.initializeKanbanIntegration = async function() {
        await this.kanbanIntegration.initialize();
    };

    // Переопределяем метод создания Kanban доски
    const originalCreateKanbanFromIteration = plugin.createKanbanFromIteration;
    plugin.createKanbanFromIteration = async function() {
        try {
            const iteration = await this.getCurrentIteration();
            if (!iteration) {
                new Notice('❌ Не найдена текущая итерация');
                return;
            }

            const tasks = await this.getWorkItemsForIteration(iteration.id);
            const file = await this.kanbanIntegration.createKanbanBoardFromIteration(iteration, tasks);
            
            new Notice(`✅ Создана Kanban доска: ${iteration.name}`);
            return file;

        } catch (error) {
            new Notice(`❌ Ошибка создания доски: ${error.message}`);
            throw error;
        }
    };

    // Добавляем команды для Kanban
    plugin.addCommand({
        id: 'sync-all-kanban-boards',
        name: 'Синхронизировать все Kanban доски',
        callback: () => {
            plugin.kanbanIntegration.syncAllKanbanBoards();
        }
    });

    plugin.addCommand({
        id: 'create-azure-kanban',
        name: 'Создать Kanban доску из Azure DevOps',
        callback: () => {
            plugin.createKanbanFromIteration();
        }
    });
}