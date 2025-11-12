import { App, Plugin, PluginSettingTab, Setting, TFile, Notice, Editor, MarkdownView, Menu } from 'obsidian';

interface AzureDevOpsSettings {
    endpoint: string;
    organization: string;
    project: string;
    team: string;
    pat: string;
    
    assignedToFilter: string;
    workItemTypes: string;
    showOnlyUserStories: boolean;
    
    showOnlyActive: boolean;
    outputFormat: 'simple' | 'detailed' | 'minimal';
    showAssignedTo: boolean;
    showState: boolean;
    showIterationDates: boolean;
    showWorkItemType: boolean;
    showEstimate: boolean;
    showTags: boolean;
    
    autoRefresh: boolean;
    refreshInterval: number;
    customFields: string;
    stateMapping: string;
    defaultIteration: string;
    
    kanbanSync: boolean;
    kanbanAutoCreateLanes: boolean;
    kanbanShowAzureId: boolean;
    kanbanCustomFields: string;
}

const DEFAULT_SETTINGS: AzureDevOpsSettings = {
    endpoint: 'https://dev.azure.com',
    organization: '',
    project: '',
    team: '',
    pat: '',
    
    assignedToFilter: '',
    workItemTypes: 'User Story',
    showOnlyUserStories: true,
    
    showOnlyActive: true,
    outputFormat: 'detailed',
    showAssignedTo: true,
    showState: true,
    showIterationDates: true,
    showWorkItemType: true,
    showEstimate: true,
    showTags: true,
    
    autoRefresh: false,
    refreshInterval: 30,
    customFields: 'System.Title,System.State,System.AssignedTo,System.WorkItemType,Microsoft.VSTS.Scheduling.Effort,System.Tags',
    stateMapping: 'New:To Do;Active:In Progress;Resolved:Done;Closed:Done',
    defaultIteration: 'current',
    
    kanbanSync: false,
    kanbanAutoCreateLanes: true,
    kanbanShowAzureId: true,
    kanbanCustomFields: 'System.Title,System.State'
}

interface WorkItem {
    id: number;
    fields: {
        'System.Id': number;
        'System.Title': string;
        'System.State': string;
        'System.WorkItemType': string;
        'System.AssignedTo'?: {
            displayName: string;
            uniqueName: string;
        };
        'System.Tags'?: string;
        'Microsoft.VSTS.Scheduling.Effort'?: number;
        'System.IterationPath'?: string;
        'System.AreaPath'?: string;
        'System.Description'?: string;
        [key: string]: any;
    };
    url: string;
}

interface Iteration {
    id: string;
    name: string;
    path: string;
    attributes: {
        startDate: string;
        finishDate: string;
    };
}

export default class AzureDevOpsPlugin extends Plugin {
    settings: AzureDevOpsSettings;
    private refreshInterval: number | null = null;
    private lastRefreshTime: number = 0;

    async onload() {
        await this.loadSettings();

        this.addCommand({
            id: 'insert-azure-tasks',
            name: 'Вставить задачи текущей итерации',
            editorCallback: (editor: Editor) => {
                this.insertTasksToEditor(editor);
            }
        });

        this.addCommand({
            id: 'insert-azure-tasks-custom',
            name: 'Вставить задачи с настройками',
            editorCallback: (editor: Editor) => {
                this.insertCustomTasksToEditor(editor);
            }
        });

        this.addCommand({
            id: 'refresh-azure-tasks',
            name: 'Обновить все Azure DevOps задачи',
            callback: () => {
                this.refreshAllTasksInVault();
            }
        });

        this.addCommand({
            id: 'create-kanban-from-iteration',
            name: 'Создать Kanban доску из итерации',
            callback: () => {
                this.createKanbanFromIteration();
            }
        });

        this.addCommand({
            id: 'test-connection',
            name: 'Тест подключения к Azure DevOps',
            callback: async () => {
                await this.testConnection();
            }
        });

        const statusBar = this.addStatusBarItem();
        statusBar.setText('🔄 Azure DevOps');
        statusBar.addClass('azure-status-bar');
        statusBar.onClickEvent(() => {
            this.quickInsertTasks();
        });

        this.addSettingTab(new AzureDevOpsSettingTab(this.app, this));

        this.registerMarkdownCodeBlockProcessor('azure-tasks', (source, el, ctx) => {
            this.renderTasksBlock(source, el, ctx);
        });

        this.registerMarkdownCodeBlockProcessor('azure-iteration', (source, el, ctx) => {
            this.renderIterationBlock(source, el, ctx);
        });

        this.registerMarkdownPostProcessor((el, ctx) => {
            this.processInlineTasks(el, ctx);
        });

        this.registerEvent(
            this.app.workspace.on('file-menu', (menu: Menu, file: TFile) => {
                this.addFileContextMenu(menu, file);
            })
        );

        this.enhanceKanbanIntegration();

        if (this.settings.autoRefresh) {
            this.startAutoRefresh();
        }

        console.log('Azure DevOps Integration Plugin loaded');
    }

    onunload() {
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
        }
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
        if (this.settings.autoRefresh) {
            this.startAutoRefresh();
        } else {
            this.stopAutoRefresh();
        }
    }

    async testConnection(): Promise<boolean> {
        try {
            const iterations = await this.getIterations();
            new Notice(`✅ Подключение успешно! Найдено итераций: ${iterations.length}`);
            return true;
        } catch (error: any) {
            new Notice(`❌ Ошибка подключения: ${error.message}`);
            return false;
        }
    }

    async getIterations(timeframe: string = 'current'): Promise<Iteration[]> {
        const url = `${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/${this.settings.team}/_apis/work/teamsettings/iterations?$timeframe=${timeframe}&api-version=7.0`;
        
        const response = await this.makeRequest(url);
        const data = await response.json();
        return data.value || [];
    }

    async getCurrentIteration(): Promise<Iteration | null> {
        const iterations = await this.getIterations('current');
        return iterations.length > 0 ? iterations[0] : null;
    }

    async getWorkItemsForIteration(iterationId: string): Promise<WorkItem[]> {
        const iterationUrl = `${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/${this.settings.team}/_apis/work/teamsettings/iterations/${iterationId}/workitems?api-version=7.0`;
        
        const iterationResponse = await this.makeRequest(iterationUrl);
        const iterationData = await iterationResponse.json();
        
        if (!iterationData.workItemRelations || iterationData.workItemRelations.length === 0) {
            return [];
        }

        const workItemIds = iterationData.workItemRelations.map(rel => rel.target.id);
        return await this.getWorkItemsDetails(workItemIds);
    }

    async getWorkItemsDetails(workItemIds: number[]): Promise<WorkItem[]> {
        if (workItemIds.length === 0) return [];

        const workItemsUrl = `${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/_apis/wit/workitems?ids=${workItemIds.join(',')}&api-version=7.0`;
        const workItemsResponse = await this.makeRequest(workItemsUrl);
        const workItemsData = await workItemsResponse.json();
        
        return workItemsData.value || [];
    }

    async updateWorkItemState(workItemId: number, newState: string): Promise<boolean> {
        try {
            const url = `${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/_apis/wit/workitems/${workItemId}?api-version=7.0`;
            
            const patchDocument = [
                {
                    op: "add",
                    path: "/fields/System.State",
                    value: newState
                }
            ];

            const headers = new Headers({
                'Authorization': 'Basic ' + btoa(':' + this.settings.pat),
                'Content-Type': 'application/json-patch+json'
            });

            const response = await fetch(url, {
                method: 'PATCH',
                headers: headers,
                body: JSON.stringify(patchDocument)
            });

            return response.ok;
        } catch (error) {
            console.error('Error updating work item:', error);
            return false;
        }
    }

    async makeRequest(url: string): Promise<Response> {
        const headers = new Headers({
            'Authorization': 'Basic ' + btoa(':' + this.settings.pat),
            'Content-Type': 'application/json'
        });

        const response = await fetch(url, { headers });

        if (!response.ok) {
            throw new Error(`Azure DevOps API error: ${response.status} ${response.statusText}`);
        }

        return response;
    }

    validateSettings(): boolean {
        return !!this.settings.organization && 
               !!this.settings.project && 
               !!this.settings.pat &&
               !!this.settings.team;
    }

    async renderTasksBlock(source: string, el: HTMLElement, ctx: any) {
        const container = el.createDiv({ cls: 'azure-tasks-container' });
        
        try {
            const params = this.parseBlockParams(source);
            const iteration = params.iteration || 'current';
            const tasks = await this.getTasksForIteration(iteration);
            
            const filteredTasks = this.filterTasks(tasks, params);
            this.renderTasksList(filteredTasks, container, params);

        } catch (error: any) {
            container.createDiv({ 
                text: `❌ Ошибка Azure DevOps: ${error.message}`,
                cls: 'azure-error' 
            });
        }
    }

    async renderIterationBlock(source: string, el: HTMLElement, ctx: any) {
        const container = el.createDiv({ cls: 'azure-iteration-container' });
        
        try {
            const params = this.parseBlockParams(source);
            const iteration = await this.getIterationByIdOrName(params.iteration || 'current');
            
            if (!iteration) {
                container.createDiv({ text: '❌ Итерация не найдена', cls: 'azure-error' });
                return;
            }

            this.renderIterationInfo(iteration, container);
            
            if (params.showTasks !== false) {
                const tasks = await this.getWorkItemsForIteration(iteration.id);
                const filteredTasks = this.filterTasks(tasks, params);
                this.renderTasksList(filteredTasks, container, params);
            }

        } catch (error: any) {
            container.createDiv({ 
                text: `❌ Ошибка: ${error.message}`,
                cls: 'azure-error' 
            });
        }
    }

    renderTasksList(tasks: WorkItem[], container: HTMLElement, params: any = {}) {
        if (tasks.length === 0) {
            container.createDiv({ 
                text: '✅ Нет задач для отображения',
                cls: 'azure-no-tasks' 
            });
            return;
        }

        const format = params.format || this.settings.outputFormat;
        const groupedTasks = this.groupTasksByType(tasks);

        if (!this.isKanbanBoard()) {
            const header = container.createDiv({ cls: 'azure-tasks-header' });
            header.createEl('h3', { text: `🎯 Azure DevOps Tasks (${tasks.length})` });
            
            const refreshBtn = header.createEl('button', { 
                text: '🔄 Обновить',
                cls: 'azure-refresh-btn'
            });
            refreshBtn.onclick = async () => {
                const newTasks = await this.getTasksForIteration(params.iteration || 'current');
                const newFilteredTasks = this.filterTasks(newTasks, params);
                container.empty();
                this.renderTasksList(newFilteredTasks, container, params);
            };
        }

        for (const [type, items] of Object.entries(groupedTasks)) {
            if (!this.isKanbanBoard()) {
                const typeSection = container.createDiv({ cls: 'azure-task-type-section' });
                typeSection.createEl('h4', { 
                    text: `${this.getTypeEmoji(type)} ${type} (${items.length})`,
                    cls: 'azure-task-type-header'
                });

                items.forEach(task => {
                    this.renderTaskItem(task, typeSection, format, params);
                });
            } else {
                items.forEach(task => {
                    this.renderTaskItem(task, container, format, params);
                });
            }
        }

        if (!this.isKanbanBoard()) {
            const footer = container.createDiv({ cls: 'azure-tasks-footer' });
            footer.createDiv({ 
                text: `🕒 Обновлено: ${new Date().toLocaleString()}`,
                cls: 'azure-tasks-info'
            });
        }
    }

    renderTaskItem(task: WorkItem, container: HTMLElement, format: string = 'detailed', params: any = {}) {
        const isKanban = this.isKanbanBoard();
        const taskEl = container.createDiv({ 
            cls: `azure-task-item ${isKanban ? 'kanban-view' : ''} ${format === 'minimal' ? 'minimal-view' : ''}`
        });
        
        taskEl.setAttr('data-workitem-type', task.fields['System.WorkItemType']);
        taskEl.setAttr('data-state', task.fields['System.State']);
        
        const state = task.fields['System.State'];
        const assignedTo = task.fields['System.AssignedTo']?.displayName || 'Не назначено';
        const title = task.fields['System.Title'];
        const workItemType = task.fields['System.WorkItemType'];
        const estimate = task.fields['Microsoft.VSTS.Scheduling.Effort'];
        const tags = task.fields['System.Tags'];
        
        const taskUrl = `${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/_workitems/edit/${task.id}/`;

        if (isKanban || this.settings.kanbanSync) {
            const checkbox = taskEl.createEl('input', { 
                type: 'checkbox',
                cls: 'azure-task-checkbox'
            });
            checkbox.checked = ['Done', 'Closed', 'Resolved'].includes(state);
            checkbox.onchange = async () => {
                const newState = checkbox.checked ? 'Done' : 'To Do';
                const success = await this.updateWorkItemState(task.id, newState);
                if (success) {
                    new Notice(`✅ Статус задачи ${task.id} обновлен`);
                } else {
                    new Notice(`❌ Ошибка обновления задачи ${task.id}`);
                    checkbox.checked = !checkbox.checked;
                }
            };
        }

        const titleEl = taskEl.createDiv({ cls: 'azure-task-title' });
        const link = titleEl.createEl('a', { 
            text: `${this.getStateEmoji(state)} ${title}`,
            cls: `azure-task-link azure-state-${state.toLowerCase().replace(/\s+/g, '-')}`
        });
        link.href = taskUrl;
        link.setAttr('target', '_blank');

        if (this.settings.kanbanShowAzureId && !isKanban) {
            titleEl.createSpan({
                text: ` #${task.id}`,
                cls: 'azure-task-id-small'
            });
        }

        if (format !== 'minimal') {
            const metaEl = taskEl.createDiv({ cls: 'azure-task-meta' });
            
            if (isKanban) {
                if (this.settings.showAssignedTo && assignedTo !== 'Не назначено') {
                    metaEl.createSpan({
                        text: `👤 ${assignedTo}`,
                        cls: 'azure-task-assignee'
                    });
                }
                
                if (this.settings.showState) {
                    metaEl.createSpan({
                        text: `📊 ${state}`,
                        cls: 'azure-task-state'
                    });
                }
                
                if (estimate && this.settings.showEstimate) {
                    metaEl.createSpan({
                        text: `⏱️ ${estimate}`,
                        cls: 'azure-task-estimate'
                    });
                }
            } else {
                if (this.settings.showState && format !== 'simple') {
                    metaEl.createSpan({
                        text: `📊 ${state}`,
                        cls: 'azure-task-state'
                    });
                }

                if (this.settings.showAssignedTo) {
                    metaEl.createSpan({
                        text: `👤 ${assignedTo}`,
                        cls: 'azure-task-assignee'
                    });
                }

                if (this.settings.showWorkItemType && format === 'detailed') {
                    metaEl.createSpan({
                        text: `📝 ${workItemType}`,
                        cls: 'azure-task-type'
                    });
                }

                if (this.settings.showEstimate && estimate && format === 'detailed') {
                    metaEl.createSpan({
                        text: `⏱️ ${estimate} story points`,
                        cls: 'azure-task-estimate'
                    });
                }

                if (this.settings.showTags && tags && format === 'detailed') {
                    metaEl.createSpan({
                        text: `🏷️ ${tags}`,
                        cls: 'azure-task-tags'
                    });
                }
            }
        }

        taskEl.oncontextmenu = (e) => {
            e.preventDefault();
            this.showTaskContextMenu(task, e);
        };
    }

    renderIterationInfo(iteration: Iteration, container: HTMLElement) {
        const infoEl = container.createDiv({ cls: 'azure-iteration-info' });
        
        infoEl.createEl('h3', { text: `📅 ${iteration.name}` });
        
        const datesEl = infoEl.createDiv({ cls: 'azure-iteration-dates' });
        datesEl.createSpan({ 
            text: `📅 ${new Date(iteration.attributes.startDate).toLocaleDateString()} - ${new Date(iteration.attributes.finishDate).toLocaleDateString()}` 
        });
        
        datesEl.createSpan({ 
            text: ` | 🛣️ ${iteration.path}`,
            cls: 'azure-iteration-path'
        });
    }

    parseBlockParams(source: string): any {
        const params: any = {};
        const lines = source.split('\n').filter(line => line.trim());
        
        lines.forEach(line => {
            const [key, ...valueParts] = line.split(':');
            if (key && valueParts.length > 0) {
                const value = valueParts.join(':').trim();
                params[key.trim()] = 
                    value === 'true' ? true :
                    value === 'false' ? false :
                    !isNaN(Number(value)) ? Number(value) : value;
            }
        });
        
        return params;
    }

    parseStateMapping(): Record<string, string> {
        const mapping: Record<string, string> = {};
        const pairs = this.settings.stateMapping.split(';');
        
        pairs.forEach(pair => {
            const [azureState, kanbanState] = pair.split(':');
            if (azureState && kanbanState) {
                mapping[azureState.trim()] = kanbanState.trim();
            }
        });
        
        return mapping;
    }

    async getTasksForIteration(iteration: string): Promise<WorkItem[]> {
        if (iteration === 'current') {
            const currentIteration = await this.getCurrentIteration();
            return currentIteration ? await this.getWorkItemsForIteration(currentIteration.id) : [];
        } else {
            return await this.getWorkItemsForIteration(iteration);
        }
    }

    async getIterationByIdOrName(iteration: string): Promise<Iteration | null> {
        if (iteration === 'current') {
            return await this.getCurrentIteration();
        }
        
        const iterations = await this.getIterations('current');
        const found = iterations.find(it => 
            it.id === iteration || it.name === iteration || it.path === iteration
        );
        
        return found || null;
    }

    filterTasks(tasks: WorkItem[], params: any): WorkItem[] {
        let filtered = tasks;

        const assignedTo = params.assignedTo || this.settings.assignedToFilter;
        if (assignedTo) {
            filtered = filtered.filter(task => 
                task.fields['System.AssignedTo']?.displayName === assignedTo
            );
        }

        let workItemTypes = params.workItemTypes || this.settings.workItemTypes;
        
        if (this.settings.showOnlyUserStories) {
            workItemTypes = 'User Story';
        }
        
        if (workItemTypes) {
            const types = workItemTypes.split(',').map((t: string) => t.trim());
            filtered = filtered.filter(task => types.includes(task.fields['System.WorkItemType']));
        }

        if (params.state) {
            const states = params.state.split(',').map((s: string) => s.trim());
            filtered = filtered.filter(task => states.includes(task.fields['System.State']));
        }

        if (params.tags) {
            const tags = params.tags.split(',').map((t: string) => t.trim());
            filtered = filtered.filter(task => 
                tags.some((tag: string) => task.fields['System.Tags']?.includes(tag))
            );
        }

        if (params.showOnlyActive !== false && this.settings.showOnlyActive) {
            filtered = filtered.filter(task => 
                !['Done', 'Closed', 'Resolved'].includes(task.fields['System.State'])
            );
        }

        return filtered;
    }

    groupTasksByType(tasks: WorkItem[]): Record<string, WorkItem[]> {
        const groups: Record<string, WorkItem[]> = {};
        
        tasks.forEach(task => {
            const type = task.fields['System.WorkItemType'];
            if (!groups[type]) {
                groups[type] = [];
            }
            groups[type].push(task);
        });

        const typePriority: Record<string, number> = {
            'Epic': 1,
            'Feature': 2,
            'User Story': 3,
            'Task': 4,
            'Bug': 5
        };

        const sortedGroups: Record<string, WorkItem[]> = {};
        Object.keys(groups)
            .sort((a, b) => (typePriority[a] || 99) - (typePriority[b] || 99))
            .forEach(key => {
                sortedGroups[key] = groups[key];
            });

        return sortedGroups;
    }

    getTypeEmoji(type: string): string {
        const emojis: Record<string, string> = {
            'Epic': '🏰',
            'Feature': '⭐',
            'User Story': '📖',
            'Task': '✅',
            'Bug': '🐛',
            'Issue': '⚠️',
            'Test Case': '🧪'
        };
        return emojis[type] || '📝';
    }

    getStateEmoji(state: string): string {
        const emojis: Record<string, string> = {
            'New': '🆕',
            'Active': '🔵',
            'In Progress': '🔄',
            'Resolved': '✅',
            'Closed': '✔️',
            'Done': '🎯',
            'To Do': '📋',
            'Committed': '📝'
        };
        return emojis[state] || '❓';
    }

    isKanbanBoard(): boolean {
        const activeFile = this.app.workspace.getActiveFile();
        return activeFile?.extension === 'kanban';
    }

    async insertTasksToEditor(editor: Editor) {
        try {
            const tasks = await this.getTasksForIteration('current');
            const tasksText = this.formatTasksForEditor(tasks);
            
            const cursor = editor.getCursor();
            editor.replaceRange(tasksText, cursor);
            
            new Notice(`✅ Добавлено ${tasks.length} задач`);
        } catch (error: any) {
            new Notice(`❌ Ошибка: ${error.message}`);
        }
    }

    async insertCustomTasksToEditor(editor: Editor) {
        const tasksText = "```azure-tasks\niteration: current\nformat: detailed\nshowOnlyActive: true\n```\n";
        
        const cursor = editor.getCursor();
        editor.replaceRange(tasksText, cursor);
    }

    async quickInsertTasks() {
        const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (activeView) {
            this.insertTasksToEditor(activeView.editor);
        }
    }

    async refreshAllTasksInVault() {
        new Notice('🔄 Обновление всех Azure DevOps задач...');
        
        this.app.workspace.getLeavesOfType('markdown').forEach(leaf => {
            if (leaf.view instanceof MarkdownView) {
                leaf.view.previewMode.rerender(true);
            }
        });
        
        this.lastRefreshTime = Date.now();
    }

    processInlineTasks(el: HTMLElement, ctx: any) {
        const azureLinks = el.findAll('a[href*="azure-devops://"]');
        azureLinks.forEach(link => {
            link.addClass('azure-inline-task');
        });
    }

    enhanceKanbanIntegration() {
        this.registerMarkdownPostProcessor((el, ctx) => {
            const isKanban = this.isKanbanBoard();
            if (!isKanban) return;
            
            const azureTasks = el.findAll('.azure-task-item');
            azureTasks.forEach(taskEl => {
                taskEl.addClass('kanban-azure-integrated');
                
                const type = taskEl.getAttr('data-workitem-type');
                if (type === 'User Story') {
                    taskEl.addClass('user-story-highlight');
                }
            });
        });
    }

    showTaskContextMenu(task: WorkItem, event: MouseEvent) {
        const menu = new Menu();
        
        menu.addItem(item => {
            item.setTitle('📋 Копировать ID')
                .setIcon('documents')
                .onClick(() => {
                    navigator.clipboard.writeText(task.id.toString());
                    new Notice(`✅ Скопирован ID: ${task.id}`);
                });
        });
        
        menu.addItem(item => {
            item.setTitle('🔗 Копировать ссылку')
                .setIcon('link')
                .onClick(() => {
                    const url = `${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/_workitems/edit/${task.id}/`;
                    navigator.clipboard.writeText(url);
                    new Notice('✅ Ссылка скопирована');
                });
        });
        
        menu.addItem(item => {
            item.setTitle('📝 Копировать заголовок')
                .setIcon('document')
                .onClick(() => {
                    navigator.clipboard.writeText(task.fields['System.Title']);
                    new Notice('✅ Заголовок скопирован');
                });
        });
        
        menu.addSeparator();
        
        const states = ['To Do', 'In Progress', 'Done'];
        states.forEach(state => {
            if (state !== task.fields['System.State']) {
                menu.addItem(item => {
                    item.setTitle(`🔄 Изменить статус на "${state}"`)
                        .onClick(async () => {
                            const success = await this.updateWorkItemState(task.id, state);
                            if (success) {
                                new Notice(`✅ Статус изменен на "${state}"`);
                                this.refreshAllTasksInVault();
                            } else {
                                new Notice('❌ Ошибка изменения статуса');
                            }
                        });
                });
            }
        });
        
        menu.showAtMouseEvent(event);
    }

    addFileContextMenu(menu: Menu, file: TFile) {
        if (file.extension === 'md') {
            menu.addItem(item => {
                item.setTitle('🎯 Вставить задачи Azure DevOps')
                    .setIcon('azure')
                    .onClick(async () => {
                        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
                        if (view) {
                            this.insertTasksToEditor(view.editor);
                        }
                    });
            });
        }
    }

    startAutoRefresh() {
        this.stopAutoRefresh();
        
        this.refreshInterval = window.setInterval(() => {
            this.refreshAllTasksInVault();
        }, this.settings.refreshInterval * 60 * 1000);
    }

    stopAutoRefresh() {
        if (this.refreshInterval) {
            clearInterval(this.refreshInterval);
            this.refreshInterval = null;
        }
    }

    formatTasksForEditor(tasks: WorkItem[]): string {
        if (tasks.length === 0) {
            return '```azure-tasks\niteration: current\n```\n';
        }

        let output = '```azure-tasks\n';
        output += `iteration: current\n`;
        output += `format: ${this.settings.outputFormat}\n`;
        output += `showOnlyActive: ${this.settings.showOnlyActive}\n`;
        output += '```\n\n';

        return output;
    }

    async createKanbanFromIteration(): Promise<void> {
        try {
            const iteration = await this.getCurrentIteration();
            if (!iteration) {
                new Notice('❌ Не найдена текущая итерация');
                return;
            }

            const tasks = await this.getWorkItemsForIteration(iteration.id);
            
            let content = '---\nkanban-plugin: basic\n---\n\n';
            content += `# ${iteration.name}\n\n`;
            content += `**Даты:** ${new Date(iteration.attributes.startDate).toLocaleDateString()} - ${new Date(iteration.attributes.finishDate).toLocaleDateString()}\n\n`;

            const stateMapping = this.parseStateMapping();
            const lanes = ['To Do', 'In Progress', 'Done'];
            
            lanes.forEach(lane => {
                content += `## ${lane}\n\n`;
                
                const laneTasks = tasks.filter(task => {
                    const mappedState = stateMapping[task.fields['System.State']] || task.fields['System.State'];
                    return mappedState === lane;
                });

                laneTasks.forEach(task => {
                    content += `- [ ] **${task.fields['System.Title']}**\n`;
                    content += `  - Azure ID: ${task.id}\n`;
                    content += `  - Type: ${task.fields['System.WorkItemType']}\n`;
                    if (task.fields['System.AssignedTo']) {
                        content += `  - Assignee: ${task.fields['System.AssignedTo'].displayName}\n`;
                    }
                    content += `  - [Open in Azure](${this.settings.endpoint}/${this.settings.organization}/${this.settings.project}/_workitems/edit/${task.id}/)\n\n`;
                });

                content += `\n`;
            });

            const fileName = `Azure DevOps - ${iteration.name}.kanban`;
            const file = await this.app.vault.create(fileName, content);
            await this.app.workspace.getLeaf(true).openFile(file);
            
            new Notice(`✅ Создана Kanban доска: ${iteration.name}`);

        } catch (error: any) {
            new Notice(`❌ Ошибка создания доски: ${error.message}`);
        }
    }
}

class AzureDevOpsSettingTab extends PluginSettingTab {
    plugin: AzureDevOpsPlugin;

    constructor(app: App, plugin: AzureDevOpsPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        this.addHeader(containerEl, 'Azure DevOps Integration');
        this.addConnectionSettings(containerEl);
        this.addFilterSettings(containerEl);
        this.addDisplaySettings(containerEl);
        this.addKanbanSettings(containerEl);
        this.addAdvancedSettings(containerEl);
        this.addTestSection(containerEl);
    }

    addHeader(containerEl: HTMLElement, text: string) {
        containerEl.createEl('h2', { text });
    }

    addConnectionSettings(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: '🔗 Настройки подключения' });

        new Setting(containerEl)
            .setName('Organization')
            .setDesc('Имя организации')
            .addText(text => text
                .setPlaceholder('my-organization')
                .setValue(this.plugin.settings.organization)
                .onChange(async (value) => {
                    this.plugin.settings.organization = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Project')
            .setDesc('Имя проекта')
            .addText(text => text
                .setPlaceholder('my-project')
                .setValue(this.plugin.settings.project)
                .onChange(async (value) => {
                    this.plugin.settings.project = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Team')
            .setDesc('Имя команды')
            .addText(text => text
                .setPlaceholder('my-team')
                .setValue(this.plugin.settings.team)
                .onChange(async (value) => {
                    this.plugin.settings.team = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Personal Access Token')
            .setDesc('PAT токен с правами Work Items (Read) и Iterations (Read)')
            .addText(text => text
                .setPlaceholder('your-pat-token')
                .setValue(this.plugin.settings.pat)
                .onChange(async (value) => {
                    this.plugin.settings.pat = value;
                    await this.plugin.saveSettings();
                }));
    }

    addFilterSettings(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: '🎯 Настройки фильтрации' });

        new Setting(containerEl)
            .setName('Исполнитель')
            .setDesc('Показывать задачи только для конкретного исполнителя (оставьте пустым для всех)')
            .addText(text => text
                .setPlaceholder('John Doe')
                .setValue(this.plugin.settings.assignedToFilter)
                .onChange(async (value) => {
                    this.plugin.settings.assignedToFilter = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Только User Stories')
            .setDesc('Показывать только User Stories (скрывать Tasks, Bugs и другие типы)')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showOnlyUserStories)
                .onChange(async (value) => {
                    this.plugin.settings.showOnlyUserStories = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Типы задач')
            .setDesc('Какие типы задач показывать (через запятую: User Story, Task, Bug, etc.)')
            .addText(text => text
                .setPlaceholder('User Story')
                .setValue(this.plugin.settings.workItemTypes)
                .onChange(async (value) => {
                    this.plugin.settings.workItemTypes = value;
                    await this.plugin.saveSettings();
                }));
    }

    addDisplaySettings(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: '👁️ Настройки отображения' });

        new Setting(containerEl)
            .setName('Формат отображения')
            .setDesc('Стиль отображения задач')
            .addDropdown(dropdown => dropdown
                .addOption('detailed', 'Подробный')
                .addOption('simple', 'Простой')
                .addOption('minimal', 'Минимальный')
                .setValue(this.plugin.settings.outputFormat)
                .onChange(async (value: 'simple' | 'detailed' | 'minimal') => {
                    this.plugin.settings.outputFormat = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Только активные задачи')
            .setDesc('Показывать только незавершенные задачи')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showOnlyActive)
                .onChange(async (value) => {
                    this.plugin.settings.showOnlyActive = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Показывать исполнителя')
            .setDesc('Отображать назначенного пользователя')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showAssignedTo)
                .onChange(async (value) => {
                    this.plugin.settings.showAssignedTo = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Показывать статус')
            .setDesc('Отображать текущий статус задачи')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showState)
                .onChange(async (value) => {
                    this.plugin.settings.showState = value;
                    await this.plugin.saveSettings();
                }));
    }

    addKanbanSettings(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: '📋 Kanban интеграция' });

        new Setting(containerEl)
            .setName('Синхронизация с Kanban')
            .setDesc('Автоматическая синхронизация статусов задач')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.kanbanSync)
                .onChange(async (value) => {
                    this.plugin.settings.kanbanSync = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Показывать Azure ID')
            .setDesc('Отображать ID задачи из Azure DevOps')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.kanbanShowAzureId)
                .onChange(async (value) => {
                    this.plugin.settings.kanbanShowAzureId = value;
                    await this.plugin.saveSettings();
                }));
    }

    addAdvancedSettings(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: '⚙️ Дополнительные настройки' });

        new Setting(containerEl)
            .setName('Авто-обновление')
            .setDesc('Автоматически обновлять задачи')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.autoRefresh)
                .onChange(async (value) => {
                    this.plugin.settings.autoRefresh = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName('Интервал обновления (минуты)')
            .setDesc('Как часто обновлять задачи')
            .addText(text => text
                .setPlaceholder('30')
                .setValue(this.plugin.settings.refreshInterval.toString())
                .onChange(async (value) => {
                    this.plugin.settings.refreshInterval = Number(value) || 30;
                    await this.plugin.saveSettings();
                }));
    }

    addTestSection(containerEl: HTMLElement) {
        containerEl.createEl('h3', { text: '🧪 Тестирование' });

        new Setting(containerEl)
            .setName('Проверка подключения')
            .setDesc('Тестирование подключения к Azure DevOps')
            .addButton(button => button
                .setButtonText('Тестировать подключение')
                .setCta()
                .onClick(async () => {
                    const success = await this.plugin.testConnection();
                    if (success) {
                        button.setButtonText('✅ Успешно!');
                    } else {
                        button.setButtonText('❌ Ошибка');
                    }
                    setTimeout(() => button.setButtonText('Тестировать подключение'), 3000);
                }));

        new Setting(containerEl)
            .setName('Создать Kanban доску')
            .setDesc('Создать новую Kanban доску из текущей итерации')
            .addButton(button => button
                .setButtonText('Создать доску')
                .onClick(async () => {
                    await this.plugin.createKanbanFromIteration();
                }));

        new Setting(containerEl)
            .setName('Обновить все задачи')
            .setDesc('Принудительно обновить все задачи в vault')
            .addButton(button => button
                .setButtonText('Обновить')
                .onClick(async () => {
                    await this.plugin.refreshAllTasksInVault();
                }));
    }
}